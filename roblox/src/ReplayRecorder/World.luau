--!strict
--[[
	Handles everything that is not a player, without the game having to report it:

		- scenery: which parts exist, appear, disappear or change color
		- objects: parts that started moving (door, car, ball, projectile)
		- characters that do not belong to players (zombie, boss, shopkeeper)

	Still parts are watched in rotation, a few thousand per frame. When one moves, it
	leaves the scenery and becomes an object, along with the parts that moved with it.
]]

local Players = game:GetService("Players")

local MapSnapshot = require(script.Parent.MapSnapshot)
local Shapes = require(script.Parent.Shapes)
local Text = require(script.Parent.Text)

local MAX_DRAWN = 3000 -- scenery parts drawn at the same time
local MAX_WATCHED = 40000
local MAX_AUTO = 250 -- objects found automatically, at the same time
local MAX_TAGGED = 50
local MAX_PIECES = 60 -- parts per object
local MAX_NEIGHBORS = 400 -- models larger than this are the map, not an object
local MAX_ADDS_PER_CHUNK = 2000 -- HttpService limits the request to 1 MB
local MAX_CHANGES = 40 -- color or size changes per part
local MAX_LOOSE = 3 -- after this, the part moves on its own
local SCAN_PER_FRAME = 2000
local PENDING_PER_FRAME = 1500
-- Expensive work per frame, so an explosion or a map change does not freeze the game.
local BUDGET = 250
local PROMOTE_COST = 10
local IDLE_FRAMES = 50
local SETTLE_FRAMES = 5 -- a new part is only scenery if it outlasts a visual effect
local MIN_SIZE = 0.5 -- shells and sparks are not worth an object
local MOVED_STUDS = 0.2
local MOVED_COS = 0.998 -- about 3.5 degrees

type PartInfo = MapSnapshot.Part
export type ObjectInfo = {
	id: number,
	name: string,
	auto: boolean,
	parts: { PartInfo }?,
	npc: { h: number, c: string }?,
}
export type AddedPart = PartInfo & { i: number, f: number }

-- A still part. index is its position in the recorded scenery, if it is there.
type Watched = {
	part: BasePart,
	slot: number,
	rest: CFrame,
	size: Vector3,
	color: Color3,
	index: number?,
	inMap: boolean,
	changes: number,
}
type Thing = {
	id: number,
	auto: boolean,
	instance: Instance,
	guide: BasePart?,
	humanoid: Humanoid?,
	health: number?,
	dead: boolean, -- down, but still in the game: may revive in the same body
	parts: { BasePart },
	offsets: { CFrame },
	cursor: number,
	last: CFrame,
	movedAt: number,
}
-- known: it was already part of the game, so it does not have to prove it is not an effect.
type Pending = { part: BasePart, seen: CFrame?, born: number, known: boolean }

-- What the recorder does with whatever is found here.
export type Sink = {
	newId: () -> number,
	push: (id: number, cframe: CFrame) -> boolean, -- false if the position is absurd
	close: (id: number) -> (),
	health: (id: number, humanoid: Humanoid, last: number?) -> number?,
	died: (id: number, humanoid: Humanoid, frame: number) -> (),
}

local World = {}
World.__index = World

type Fields = {
	_map: Instance,
	_sink: Sink,
	_shapes: Shapes.Shapes,
	_connections: { RBXScriptConnection },
	_list: { Watched },
	_watched: { [BasePart]: Watched },
	_cursor: number,
	_things: { [number]: Thing },
	_owner: { [Instance]: Thing },
	_autoCount: number,
	_taggedCount: number,
	_pending: { Pending },
	_humanoids: { Humanoid },
	_loose: { [BasePart]: number },
	_drawn: number,
	_nextIndex: number,
	_frame: number,
	_budget: number,
	_objects: { ObjectInfo },
	_gone: { { number } },
	_add: { AddedPart },
	_del: { { number } },
}

export type World = typeof(setmetatable({} :: Fields, World))

function World.new(map: Instance, sink: Sink): World
	return setmetatable(
		{
			_map = map,
			_sink = sink,
			_shapes = Shapes.new(),
			_connections = {},
			_list = {},
			_watched = {},
			_cursor = 0,
			_things = {},
			_owner = {},
			_autoCount = 0,
			_taggedCount = 0,
			_pending = {},
			_humanoids = {},
			_loose = setmetatable({}, { __mode = "k" }) :: any,
			_drawn = 0,
			_nextIndex = 0,
			_frame = 0,
			_budget = 0,
			_objects = {},
			_gone = {},
			_add = {},
			_del = {},
		} :: Fields,
		World
	)
end

local function isDrawn(part: BasePart): boolean
	return part.Transparency < 0.9
end

local function isPlayerCharacter(model: Instance): boolean
	return model:IsA("Model") and Players:GetPlayerFromCharacter(model) ~= nil
end

local function isPerson(model: Instance): boolean
	return model:FindFirstChildOfClass("Humanoid") ~= nil or isPlayerCharacter(model)
end

-- Parts of characters, including what they hold or wear, are not scenery.
local function isInPerson(part: Instance): boolean
	local model = part:FindFirstAncestorOfClass("Model")
	while model do
		if isPerson(model) then
			return true
		end
		model = model:FindFirstAncestorOfClass("Model")
	end
	return false
end

local function hasMoved(from: CFrame, to: CFrame): boolean
	if from == to then
		return false
	end
	return (from.Position - to.Position).Magnitude > MOVED_STUDS
		or from.LookVector:Dot(to.LookVector) < MOVED_COS
		or from.UpVector:Dot(to.UpVector) < MOVED_COS
end

-- Starts watching the game and returns the initial scenery. Tagged objects must
-- be tracked first, so they do not end up in the scenery.
function World.start(self: World): { PartInfo }
	local found: { Watched } = {}
	for _, instance in workspace:GetDescendants() do
		if instance:IsA("BasePart") then
			local watched = self:_watch(instance)
			if watched and watched.inMap and isDrawn(instance) then
				table.insert(found, watched)
			end
		elseif instance:IsA("Humanoid") then
			table.insert(self._humanoids, instance)
		end
	end
	if #found > MAX_DRAWN then
		-- Keep the largest: they are what gives the map its shape.
		table.sort(found, function(a, b)
			return a.size.X * a.size.Y * a.size.Z > b.size.X * b.size.Y * b.size.Z
		end)
		warn(`[ReplayRecorder] The map has {#found} parts; recording the {MAX_DRAWN} largest.`)
	end
	local parts: { PartInfo } = {}
	for i = 1, math.min(#found, MAX_DRAWN) do
		found[i].index = i - 1
		parts[i] = self:_describe(found[i].part)
	end
	self._drawn = #parts
	self._nextIndex = #parts

	self._connections = {
		workspace.DescendantAdded:Connect(function(instance)
			if instance:IsA("BasePart") then
				table.insert(self._pending, { part = instance, seen = nil, born = 0, known = false })
			elseif instance:IsA("Humanoid") then
				table.insert(self._humanoids, instance)
			end
		end),
		workspace.DescendantRemoving:Connect(function(instance)
			self:_onRemoving(instance)
		end),
	}
	return parts
end

function World.stop(self: World)
	for _, connection in self._connections do
		connection:Disconnect()
	end
	table.clear(self._connections)
	table.clear(self._list)
	table.clear(self._watched)
	table.clear(self._things)
	table.clear(self._owner)
	table.clear(self._pending)
	table.clear(self._humanoids)
	self._shapes:stop()
end

function World._describe(self: World, part: BasePart, offset: CFrame?): PartInfo
	return MapSnapshot.describe(part, self._shapes:of(part), offset)
end

-- Everything that changed since the last call.
function World.drain(self: World): (
	{ ObjectInfo },
	{ { number } },
	{ add: { AddedPart }, del: { { number } } },
	{ Shapes.Shape }
)
	local objects, gone, map = self._objects, self._gone, { add = self._add, del = self._del }
	self._objects, self._gone, self._add, self._del = {}, {}, {}, {}
	return objects, gone, map, self._shapes:drain()
end

function World.step(self: World, frame: number)
	self._frame = frame
	self._budget = BUDGET
	self:_takeHumanoids()
	self:_takePending()
	self:_scan()
	for _, thing in self._things do
		self:_follow(thing)
	end
end

-- Tracks it with its own name and lane, because the game asked for it.
function World.track(self: World, instance: Instance, name: string?)
	local owner = self._owner[instance]
	if (owner and not owner.auto) or not instance:IsDescendantOf(workspace) then
		return
	end
	if self._taggedCount >= MAX_TAGGED then
		warn(
			`[ReplayRecorder] Limit of {MAX_TAGGED} tagged objects reached; {instance.Name} was left unnamed.`
		)
		return
	end
	local label = Text.clip(name or instance.Name, 50)
	local humanoid = instance:FindFirstChildOfClass("Humanoid")
	if instance:IsA("Model") and humanoid then
		self:_startPerson(instance, humanoid, label, false)
		return
	end

	local parts: { BasePart } = {}
	if instance:IsA("BasePart") then
		table.insert(parts, instance)
	end
	for _, child in instance:GetDescendants() do
		if child:IsA("BasePart") and isDrawn(child) then
			table.insert(parts, child)
		end
	end
	if #parts == 0 then
		warn(`[ReplayRecorder] {instance:GetFullName()} has no visible parts; ignored.`)
		return
	end
	table.sort(parts, function(a, b)
		return a.Size.Magnitude > b.Size.Magnitude
	end)
	local guide = (instance:IsA("Model") and instance.PrimaryPart) or parts[1]
	self:_startThing(instance, guide, parts, label, false)
end

function World._watch(self: World, part: BasePart): Watched?
	if
		self._watched[part]
		or self._owner[part]
		or part:IsA("Terrain")
		or #self._list >= MAX_WATCHED
		or not part:IsDescendantOf(workspace)
		or isInPerson(part)
	then
		return nil
	end
	local watched: Watched = {
		part = part,
		slot = #self._list + 1,
		rest = part.CFrame,
		size = part.Size,
		color = part.Color,
		index = nil,
		inMap = part == self._map or part:IsDescendantOf(self._map),
		changes = 0,
	}
	self._list[watched.slot] = watched
	self._watched[part] = watched
	return watched
end

function World._unwatch(self: World, watched: Watched)
	self:_erase(watched)
	local last = self._list[#self._list]
	self._list[watched.slot] = last
	last.slot = watched.slot
	self._list[#self._list] = nil
	self._watched[watched.part] = nil
end

-- Adds to the recorded scenery, from the frame the part appeared.
function World._draw(self: World, watched: Watched, since: number?)
	if
		watched.index
		or not watched.inMap
		or self._drawn >= MAX_DRAWN
		or #self._add >= MAX_ADDS_PER_CHUNK
		or watched.changes >= MAX_CHANGES
		or watched.part.Size.Magnitude < MIN_SIZE
		or not isDrawn(watched.part)
	then
		return
	end
	self._budget -= 1
	watched.index = self._nextIndex
	watched.changes += 1
	watched.size, watched.color = watched.part.Size, watched.part.Color
	self._nextIndex += 1
	self._drawn += 1
	local info = self:_describe(watched.part) :: any
	info.i, info.f = watched.index, since or self._frame
	table.insert(self._add, info)
end

-- Removes from the recorded scenery.
function World._erase(self: World, watched: Watched)
	if watched.index then
		table.insert(self._del, { watched.index, self._frame })
		watched.index = nil
		self._drawn -= 1
	end
end

function World._scan(self: World)
	local list = self._list
	for _ = 1, math.min(SCAN_PER_FRAME, #list) do
		-- The list shrinks when a part becomes an object.
		if #list == 0 or self._budget <= 0 then
			return
		end
		self._cursor = self._cursor % #list + 1
		local watched = list[self._cursor]
		local part = watched.part
		if hasMoved(watched.rest, part.CFrame) then
			self:_promote(watched)
		elseif watched.index then
			if not isDrawn(part) then
				self:_erase(watched)
			elseif
				watched.changes < MAX_CHANGES and (part.Color ~= watched.color or part.Size ~= watched.size)
			then
				self:_erase(watched)
				self:_draw(watched)
			end
		elseif watched.inMap then
			self:_draw(watched)
		end
	end
end

-- A newly created part soon disappears (effect), moves (object) or stays (scenery).
function World._takePending(self: World)
	local pending = self._pending
	if #pending == 0 then
		return
	end
	local count = math.min(#pending, PENDING_PER_FRAME)
	local waiting = table.move(pending, count + 1, #pending, 1, {})
	local ready: { Pending } = {}
	local movers: { Pending } = {}
	local assemblies: { [BasePart]: boolean } = {}
	for i = 1, count do
		local entry = pending[i]
		local part = entry.part
		if not part:IsDescendantOf(workspace) then
			continue
		elseif not entry.seen then
			entry.seen, entry.born = part.CFrame, self._frame
			table.insert(waiting, entry)
		elseif hasMoved(entry.seen, part.CFrame) then
			table.insert(movers, entry)
			if part.AssemblyRootPart then
				assemblies[part.AssemblyRootPart] = true
			end
		else
			table.insert(ready, entry)
		end
	end

	-- A car spawns with dozens of parts: all of them must be under watch before the
	-- first one becomes an object, or the car comes out in pieces.
	local moving: { Watched } = {}
	for _, entry in movers do
		local watched = self:_watch(entry.part)
		if watched then
			watched.rest = entry.seen :: CFrame
			table.insert(moving, watched)
		end
	end
	for _, entry in ready do
		local part = entry.part
		local root = part.AssemblyRootPart
		if root and assemblies[root] then
			self:_watch(part)
		elseif self._budget <= 0 or (not entry.known and self._frame - entry.born < SETTLE_FRAMES) then
			table.insert(waiting, entry)
		else
			local watched = self:_watch(part)
			if watched then
				self:_draw(watched, if entry.known then nil else entry.born)
			end
		end
	end
	for _, watched in moving do
		-- It may already have gone with another part. Out of budget, the rotation finds it later.
		if self._budget > 0 and self._watched[watched.part] == watched then
			self:_promote(watched)
		end
	end
	self._pending = waiting
end

function World._takeHumanoids(self: World)
	local humanoids = self._humanoids
	if #humanoids == 0 then
		return
	end
	self._humanoids = {}
	for _, humanoid in humanoids do
		local model = humanoid.Parent
		if
			model
			and model:IsA("Model")
			and model:IsDescendantOf(workspace)
			and not isPlayerCharacter(model)
		then
			if not self._owner[model] and self._autoCount < MAX_AUTO then
				self:_startPerson(model, humanoid, Text.clip(model.Name, 50), true)
			end
		end
	end
end

function World._startPerson(self: World, model: Model, humanoid: Humanoid, name: string, auto: boolean)
	local root = humanoid.RootPart
	if not root or humanoid.Health <= 0 then
		return
	end
	local owner = self._owner[model]
	if owner then
		self:_finish(owner)
	end
	-- The parts may have arrived before the Humanoid.
	for _, child in model:GetDescendants() do
		local watched = if child:IsA("BasePart") then self._watched[child] else nil
		if watched then
			self:_unwatch(watched)
		end
	end
	local torso = model:FindFirstChild("UpperTorso") or model:FindFirstChild("Torso")
	local color = if torso and torso:IsA("BasePart") then torso.Color else root.Color
	local thing = self:_register(model, auto, root.CFrame)
	thing.humanoid = humanoid
	table.insert(self._objects, {
		id = thing.id,
		name = name,
		auto = auto,
		npc = { h = MapSnapshot.round(model:GetExtentsSize().Y, 1), c = color:ToHex() },
	})
end

function World._register(self: World, instance: Instance, auto: boolean, at: CFrame): Thing
	local thing: Thing = {
		id = self._sink.newId(),
		auto = auto,
		instance = instance,
		guide = nil,
		humanoid = nil,
		health = nil,
		dead = false,
		parts = {},
		offsets = {},
		cursor = 0,
		last = at,
		movedAt = self._frame,
	}
	self._things[thing.id] = thing
	self._owner[instance] = thing
	if auto then
		self._autoCount += 1
	else
		self._taggedCount += 1
	end
	return thing
end

function World._startThing(
	self: World,
	instance: Instance,
	guide: BasePart,
	parts: { BasePart },
	name: string,
	auto: boolean
)
	local origin = guide.CFrame
	local thing = self:_register(instance, auto, origin)
	thing.guide = guide
	self._owner[guide] = thing
	local infos: { PartInfo } = {}
	for i = 1, math.min(#parts, MAX_PIECES) do
		local part = parts[i]
		local owner = self._owner[part]
		if owner and owner ~= thing then
			self:_finish(owner)
		end
		local watched = self._watched[part]
		if watched then
			self:_unwatch(watched)
		end
		self._owner[part] = thing
		local offset = origin:ToObjectSpace(part.CFrame)
		table.insert(thing.parts, part)
		table.insert(thing.offsets, offset)
		if isDrawn(part) then
			table.insert(infos, self:_describe(part, offset))
		end
	end
	table.insert(self._objects, { id = thing.id, name = name, auto = auto, parts = infos })
end

-- The part moved: it becomes an object with the neighbors that made the same movement.
function World._promote(self: World, watched: Watched)
	local guide = watched.part
	if guide.Size.Magnitude < MIN_SIZE then
		self:_erase(watched)
		watched.rest = guide.CFrame
		return
	end
	if self._autoCount >= MAX_AUTO and not self:_settle() then
		-- No free slot: it disappears from the old place and tries again later.
		self:_erase(watched)
		return
	end

	self._budget -= PROMOTE_COST
	local origin, now = watched.rest, guide.CFrame
	local group: { BasePart } = {}
	local model = guide:FindFirstAncestorOfClass("Model")
	if (self._loose[guide] or 0) < MAX_LOOSE then
		local function consider(other: Instance, welded: boolean)
			if other == guide or #group >= MAX_PIECES - 1 or not other:IsA("BasePart") then
				return
			end
			local neighbor = self._watched[other]
			if not neighbor or table.find(group, other) then
				return
			end
			if not welded and not hasMoved(neighbor.rest, other.CFrame) then
				return
			end
			if not hasMoved(origin:ToObjectSpace(neighbor.rest), now:ToObjectSpace(other.CFrame)) then
				table.insert(group, other)
			end
		end
		for _, other in guide:GetConnectedParts(true) do
			consider(other, true)
		end
		if model and model ~= self._map then
			local neighbors = model:GetDescendants()
			if #neighbors <= MAX_NEIGHBORS then
				for _, other in neighbors do
					consider(other, false)
				end
			end
		end
	end
	table.insert(group, 1, guide)

	local visible = false
	for _, part in group do
		visible = visible or isDrawn(part)
	end
	if not visible then
		-- Invisible collision box: still watched, in its new place.
		watched.rest = now
		return
	end
	local name = if model and #group > 1 then model.Name else guide.Name
	self:_startThing(guide, guide, group, Text.clip(name, 50), true)
end

-- Records the object's position and checks that it is still whole.
function World._follow(self: World, thing: Thing)
	local humanoid = thing.humanoid
	if humanoid then
		local root = humanoid.RootPart
		local present = root ~= nil and root:IsDescendantOf(workspace)
		if humanoid.Health <= 0 then
			self:_setDead(thing, humanoid)
		elseif not root or not present then
			if not thing.dead then
				self:_finish(thing)
			end
		else
			if thing.dead then
				thing.dead = false
				self._autoCount += if thing.auto then 1 else 0
			end
			self._sink.push(thing.id, root.CFrame)
			thing.health = self._sink.health(thing.id, humanoid, thing.health)
		end
		return
	end

	local guide = thing.guide :: BasePart
	local now = guide.CFrame
	if hasMoved(thing.last, now) then
		thing.last, thing.movedAt = now, self._frame
	end
	if not self._sink.push(thing.id, now) then
		-- Very far from the map: this is how many games "store" projectiles.
		self:_release(thing, false)
		return
	end
	if thing.auto and #thing.parts > 1 then
		thing.cursor = thing.cursor % #thing.parts + 1
		local part = thing.parts[thing.cursor]
		if hasMoved(thing.offsets[thing.cursor], now:ToObjectSpace(part.CFrame)) then
			self:_release(thing, true)
		end
	end
end

-- The dead do not take a slot: some games leave bodies on the ground until the end.
function World._setDead(self: World, thing: Thing, humanoid: Humanoid)
	if not thing.dead then
		thing.dead = true
		thing.health = nil
		self._autoCount -= if thing.auto then 1 else 0
		self._sink.died(thing.id, humanoid, self._frame)
	end
end

-- The object ceases to exist in the replay.
function World._finish(self: World, thing: Thing)
	if not self._things[thing.id] then
		return
	end
	self._things[thing.id] = nil
	if self._owner[thing.instance] == thing then
		self._owner[thing.instance] = nil
	end
	for _, part in thing.parts do
		if self._owner[part] == thing then
			self._owner[part] = nil
		end
	end
	if not thing.auto then
		self._taggedCount -= 1
	elseif not thing.dead then
		self._autoCount -= 1
	end
	self._sink.close(thing.id)
	table.insert(self._gone, { thing.id, self._frame })
end

-- Dissolves the object and goes back to watching its parts.
function World._release(self: World, thing: Thing, broken: boolean)
	local now = (thing.guide :: BasePart).CFrame
	self:_finish(thing)
	for i, part in thing.parts do
		if broken and hasMoved(thing.offsets[i], now:ToObjectSpace(part.CFrame)) then
			self._loose[part] = (self._loose[part] or 0) + 1
		end
		table.insert(self._pending, { part = part, seen = part.CFrame, born = 0, known = true })
	end
end

-- Frees slots by returning to the scenery whatever has been still the longest.
function World._settle(self: World): boolean
	local idle: { Thing } = {}
	for _, thing in self._things do
		if thing.auto and not thing.humanoid and self._frame - thing.movedAt >= IDLE_FRAMES then
			table.insert(idle, thing)
		end
	end
	table.sort(idle, function(a, b)
		return a.movedAt < b.movedAt
	end)
	for i = 1, math.min(#idle, 25) do
		self:_release(idle[i], false)
	end
	return #idle > 0
end

function World._onRemoving(self: World, instance: Instance)
	if instance:IsA("BasePart") then
		local watched = self._watched[instance]
		if watched then
			self:_unwatch(watched)
			return
		end
	end
	local thing = self._owner[instance]
	if not thing then
		return
	end
	if thing.auto and not thing.humanoid and #thing.parts > 1 then
		self:_release(thing, false)
	elseif instance == thing.instance or instance == thing.guide then
		-- Many games delete the enemy the moment it dies.
		if thing.humanoid and thing.humanoid.Health <= 0 then
			self:_setDead(thing, thing.humanoid)
		end
		self:_finish(thing)
	end
end

return World
