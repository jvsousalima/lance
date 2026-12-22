--!strict
--[[
	Records a match of any game and sends it to Lance.

		local recorder = ReplayRecorder.new({
			url = "https://your-project.vercel.app",
			key = HttpService:GetSecret("LANCE_KEY"),
		})
		recorder:start()
		...
		recorder:stop()

	With no further setup, it records: the scenery and what changes in it, terrain,
	players, teams, health, deaths, what each one holds and when they use it, the
	leaderboard (leaderstats), NPCs and everything that moves. To go further:

		- "Lance" tag (CollectionService) on a ball, car or boss: gives it a name and a lane
		- recorder:mark("opened the vault", player): marks a moment on the timeline
		- recorder:shot(player, target): a shot with the exact point it hit
		- recorder:setKiller(victim, killer): who caused the death
		- recorder:setStat(player, "Gold", 50): a score that is not in leaderstats

	Runs on the server only. In games with rounds, use one recorder per round,
	created after the map has loaded.

	By default, names come out as "Player 1", "Player 2": the replay is public, and
	neither the name nor the UserId needs to leave the game.
]]

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local Teams = game:GetService("Teams")

local Encoder = require(script.Encoder)
local Hand = require(script.Hand)
local Leaderstats = require(script.Leaderstats)
local MapSnapshot = require(script.MapSnapshot)
local Text = require(script.Text)
local Uploader = require(script.Uploader)
local World = require(script.World)

local TAG = "Lance"
local FORMAT_VERSION = 1
local HZ = 10
local CHUNK_FRAMES = 50
local STATE_EVERY = 5 -- teams and scores are read every 5 frames
local MAX_FRAMES = 60 * 60 * HZ
local MAX_DISTANCE = 4e5 -- beyond this, physics broke and the server would refuse the chunk
local MAX_SHOTS = 4000 -- per chunk
local CLOSE_TIMEOUT = 20

export type Config = {
	url: string,
	key: any, -- Secret, from HttpService:GetSecret
	title: string?,
	map: Instance?, -- default: workspace
	showNames: boolean?,
}

type PlayerInfo = { id: number, name: string, team: number }
type GameEvent =
	{ f: number, k: "death", p: number, by: number? }
	| { f: number, k: "mark", p: number?, text: string }
type StatChange = { f: number, p: number, n: string, v: number | string }
type TeamChange = { f: number, p: number, team: number }
type Tracked = {
	id: number,
	team: number,
	stats: { [string]: number | string },
	custom: { Leaderstats.Stat },
	hand: Hand.Hand,
	health: number?,
	held: string?,
	added: RBXScriptConnection,
	died: RBXScriptConnection?,
}

local ReplayRecorder = {}
ReplayRecorder.__index = ReplayRecorder

type Fields = {
	_config: Config,
	_uploader: Uploader.Uploader,
	_encoder: Encoder.Encoder,
	_connections: { RBXScriptConnection },
	_players: { [Player]: Tracked },
	_world: World.World,
	_teamIndex: { [Team]: number },
	_nextId: number,
	_playerCount: number,
	_newPlayers: { PlayerInfo },
	_events: { GameEvent },
	_stats: { StatChange },
	_teams: { TeamChange },
	_health: { { f: number, p: number, v: number } },
	_held: { { f: number, p: number, v: string? } },
	_shots: { { number } },
	_uses: { { number } },
	_startedAt: number,
	_frame: number,
	_chunkStart: number,
	_seq: number,
	_state: "new" | "recording" | "stopped",
}

export type ReplayRecorder = typeof(setmetatable({} :: Fields, ReplayRecorder))

function ReplayRecorder.new(config: Config): ReplayRecorder
	assert(RunService:IsServer(), "ReplayRecorder only runs on the server")
	local authorization = if typeof(config.key) == "string"
		then "Bearer " .. config.key
		else config.key:AddPrefix("Bearer ")

	local self: ReplayRecorder
	local world = World.new(config.map or workspace, {
		newId = function()
			return self:_newId()
		end,
		push = function(id, cframe)
			return self:_push(id, cframe, true)
		end,
		close = function(id)
			self._encoder:close(id)
		end,
		health = function(id, humanoid, last)
			return self:_readHealth(id, humanoid, last)
		end,
		died = function(id, humanoid, frame)
			self:_onDied(id, humanoid, frame)
		end,
	})
	self = setmetatable(
		{
			_config = config,
			_uploader = Uploader.new(config.url, authorization),
			_encoder = Encoder.new(),
			_connections = {},
			_players = {},
			_world = world,
			_teamIndex = {},
			_nextId = 1,
			_playerCount = 0,
			_newPlayers = {},
			_events = {},
			_stats = {},
			_teams = {},
			_health = {},
			_held = {},
			_shots = {},
			_uses = {},
			_startedAt = 0,
			_frame = -1,
			_chunkStart = 0,
			_seq = 0,
			_state = "new",
		} :: Fields,
		ReplayRecorder
	)
	return self
end

function ReplayRecorder.start(self: ReplayRecorder)
	assert(self._state == "new", "Use a new ReplayRecorder for each match")
	self._state = "recording"
	-- Before the scenery, so that whatever moves is not drawn into it.
	for _, instance in CollectionService:GetTagged(TAG) do
		self:trackObject(instance)
	end
	local header = self:_header()

	self._startedAt = os.clock()
	for _, player in Players:GetPlayers() do
		self:_trackPlayer(player)
	end
	self._connections = {
		Players.PlayerAdded:Connect(function(player)
			self:_trackPlayer(player)
		end),
		Players.PlayerRemoving:Connect(function(player)
			self:_untrackPlayer(player)
		end),
		CollectionService:GetInstanceAddedSignal(TAG):Connect(function(instance)
			self:trackObject(instance)
		end),
		RunService.Heartbeat:Connect(function()
			self:_step()
		end),
	}
	game:BindToClose(function()
		self:stop()
	end)

	task.spawn(function()
		local spawnPoint = workspace:FindFirstChildWhichIsA("SpawnLocation", true)
		header.map.terrain =
			MapSnapshot.terrain(header.map.parts, if spawnPoint then spawnPoint.Position else Vector3.zero)
		local id = self._uploader:start(header)
		if id then
			print(`[ReplayRecorder] Replay: {self._config.url}/?match={id}`)
		else
			warn("[ReplayRecorder] Could not open the match; nothing will be recorded.")
			self:_disconnect()
		end
	end)
end

-- Waits for the upload to finish. Calling it twice does no harm.
function ReplayRecorder.stop(self: ReplayRecorder)
	if self._state ~= "recording" then
		return
	end
	self:_readState()
	self:_flush()
	self:_disconnect()
	self._uploader:finish(CLOSE_TIMEOUT)
end

-- Marks a moment. With player, the text comes after the name: "Player 3 opened the vault".
-- The replay is public: do not include text written by players.
function ReplayRecorder.mark(self: ReplayRecorder, text: string, player: Player?)
	if self._state ~= "recording" then
		return
	end
	local tracked = if player then self._players[player] else nil
	table.insert(self._events, {
		f = self._frame + 1,
		k = "mark" :: "mark",
		p = if tracked then tracked.id else nil,
		text = Text.clip(text, 120),
	})
end

-- Gives a part or model its own name and lane. Using the "Lance" tag does the same.
-- Without this, whatever moves still shows up in the scene, only anonymously.
function ReplayRecorder.trackObject(self: ReplayRecorder, instance: Instance, name: string?)
	if self._state == "recording" then
		self._world:track(instance, name)
	end
end

-- A shot with the exact point it hit. Without this call, the replay infers the target
-- from the direction the player faces and who lost health right after.
function ReplayRecorder.shot(self: ReplayRecorder, player: Player, target: Vector3)
	local tracked = self._players[player]
	if self._state ~= "recording" or not tracked or #self._shots >= MAX_SHOTS then
		return
	end
	-- Also false for NaN, which can come from a RemoteEvent.
	if target.Magnitude < MAX_DISTANCE then
		local x, y, z = target.X * 10, target.Y * 10, target.Z * 10
		table.insert(self._shots, {
			math.max(self._frame, 0),
			tracked.id,
			math.round(x),
			math.round(y),
			math.round(z),
		})
	end
end

-- For games with their own scoreboard, outside leaderstats.
function ReplayRecorder.setStat(self: ReplayRecorder, player: Player, name: string, value: number | string)
	local tracked = self._players[player]
	if not tracked or (type(value) == "number" and (value ~= value or math.abs(value) == math.huge)) then
		return
	end
	for _, stat in tracked.custom do
		if stat.name == name then
			stat.value = value
			return
		end
	end
	table.insert(tracked.custom, { name = name, value = value })
end

-- For games with their own damage system. Games that use the "creator" tag
-- (standard in Roblox swords) do not need to call this.
function ReplayRecorder.setKiller(_self: ReplayRecorder, victim: Player, killer: Player)
	local character = victim.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if not humanoid then
		return
	end
	local tag = humanoid:FindFirstChild("creator")
	if not (tag and tag:IsA("ObjectValue")) then
		local created = Instance.new("ObjectValue")
		created.Name = "creator"
		created.Parent = humanoid
		tag = created
	end
	(tag :: ObjectValue).Value = killer
end

function ReplayRecorder._header(self: ReplayRecorder): any
	local teams = {}
	for i, team in Teams:GetTeams() do
		if i > 32 then
			break
		end
		teams[i] = { name = Text.clip(team.Name, 50), color = team.TeamColor.Color:ToHex() }
		self._teamIndex[team] = i - 1
	end

	local map = self._config.map or workspace
	return {
		v = FORMAT_VERSION,
		title = Text.clip(self._config.title or "Match", 100),
		hz = HZ,
		teams = teams,
		map = {
			name = Text.clip(if map == workspace then "main" else map.Name, 100),
			parts = self._world:start(),
		},
	}
end

function ReplayRecorder._newId(self: ReplayRecorder): number
	local id = self._nextId
	self._nextId += 1
	return id
end

function ReplayRecorder._disconnect(self: ReplayRecorder)
	self._state = "stopped"
	for _, connection in self._connections do
		connection:Disconnect()
	end
	table.clear(self._connections)
	for player in self._players do
		self:_untrackPlayer(player)
	end
	self._world:stop()
end

function ReplayRecorder._teamOf(self: ReplayRecorder, player: Player): number
	return if player.Team then self._teamIndex[player.Team] or -1 else -1
end

function ReplayRecorder._trackPlayer(self: ReplayRecorder, player: Player)
	if self._players[player] then
		return
	end
	local id = self:_newId()
	self._playerCount += 1
	local team = self:_teamOf(player)
	table.insert(self._newPlayers, {
		id = id,
		name = if self._config.showNames
			then Text.clip(player.DisplayName, 50)
			else `Player {self._playerCount}`,
		team = team,
	})

	local tracked: Tracked
	local function onCharacter(character: Model)
		local humanoid = character:WaitForChild("Humanoid", 10)
		if not (humanoid and humanoid:IsA("Humanoid")) or self._players[player] ~= tracked then
			return
		end
		if tracked.died then
			tracked.died:Disconnect()
		end
		tracked.died = humanoid.Died:Once(function()
			tracked.health = nil
			-- First frame in which the player is no longer alive.
			self:_onDied(id, humanoid, self._frame + 1)
		end)
	end
	tracked = {
		id = id,
		team = team,
		stats = {},
		custom = {},
		hand = Hand.new(function()
			self:_use(id)
		end),
		health = nil,
		held = nil,
		added = player.CharacterAdded:Connect(onCharacter),
		died = nil,
	}
	self._players[player] = tracked
	if player.Character then
		task.spawn(onCharacter, player.Character)
	end
end

function ReplayRecorder._untrackPlayer(self: ReplayRecorder, player: Player)
	local tracked = self._players[player]
	if not tracked then
		return
	end
	tracked.hand:clear()
	tracked.added:Disconnect()
	if tracked.died then
		tracked.died:Disconnect()
	end
	self._players[player] = nil
end

function ReplayRecorder._onDied(self: ReplayRecorder, victim: number, humanoid: Humanoid, frame: number)
	local tag = humanoid:FindFirstChild("creator")
	local killer = if tag and tag:IsA("ObjectValue") then tag.Value else nil
	local tracked = if killer and killer:IsA("Player") then self._players[killer] else nil
	table.insert(self._events, {
		f = frame,
		k = "death" :: "death",
		p = victim,
		by = if tracked then tracked.id else nil,
	})
	table.insert(self._health, { f = frame, p = victim, v = 0 })
	self._encoder:close(victim)
end

-- Records health if it changed, and returns the current value as a percentage.
function ReplayRecorder._readHealth(
	self: ReplayRecorder,
	id: number,
	humanoid: Humanoid,
	last: number?
): number?
	if humanoid.MaxHealth <= 0 or humanoid.MaxHealth == math.huge then
		return nil
	end
	-- Anyone alive never shows up with 0.
	local health = math.clamp(math.ceil(humanoid.Health / humanoid.MaxHealth * 100), 1, 100)
	if health ~= last then
		table.insert(self._health, { f = self._frame, p = id, v = health })
	end
	return health
end

function ReplayRecorder._use(self: ReplayRecorder, id: number)
	if self._state == "recording" and #self._uses < MAX_SHOTS then
		table.insert(self._uses, { math.max(self._frame, 0), id })
	end
end

function ReplayRecorder._step(self: ReplayRecorder)
	-- The frame number comes from the clock: if the server stutters, the replay
	-- gets a gap instead of drifting out of time.
	local frame = math.floor((os.clock() - self._startedAt) * HZ)
	if frame <= self._frame then
		return
	end
	if frame >= MAX_FRAMES then
		warn("[ReplayRecorder] 1 hour limit reached; stopping the recording.")
		task.spawn(function()
			self:stop()
		end)
		return
	end
	if frame - self._chunkStart >= CHUNK_FRAMES then
		self:_flush()
		self._chunkStart = frame
	end
	if self._frame < 0 or frame // STATE_EVERY ~= self._frame // STATE_EVERY then
		self._frame = frame
		self:_readState()
	end
	self._frame = frame

	for player, tracked in self._players do
		self:_readPlayer(player, tracked)
	end
	self._world:step(frame)
end

function ReplayRecorder._readPlayer(self: ReplayRecorder, player: Player, tracked: Tracked)
	local character = player.Character
	if not character or not character:IsDescendantOf(workspace) then
		return
	end
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	-- Some games use custom characters without a Humanoid.
	local root = if humanoid then humanoid.RootPart else character.PrimaryPart
	if not root or (humanoid and humanoid.Health <= 0) then
		return
	end
	self:_push(tracked.id, root.CFrame, false)

	if humanoid then
		tracked.health = self:_readHealth(tracked.id, humanoid, tracked.health)
	end
	local held = tracked.hand:read(character)
	if held then
		held = Text.clip(held, 50)
	end
	if held ~= tracked.held then
		tracked.held = held
		table.insert(self._held, { f = self._frame, p = tracked.id, v = held })
	end
end

-- Returns false if the position could not be recorded.
function ReplayRecorder._push(self: ReplayRecorder, id: number, cframe: CFrame, isObject: boolean): boolean
	local position = cframe.Position
	-- Also false for NaN.
	if not (position.Magnitude < MAX_DISTANCE) then
		return false
	end
	local pitch, yaw, roll = cframe:ToEulerAnglesYXZ()
	self._encoder:push(id, self._frame - self._chunkStart, {
		x = position.X,
		y = position.Y,
		z = position.Z,
		yaw = yaw,
		pitch = if isObject then pitch else nil,
		roll = if isObject then roll else nil,
	})
	return true
end

-- Teams and scores are polled instead of listened to: it works even when the game
-- creates leaderstats late, swaps the folder or changes the value a hundred times a second.
function ReplayRecorder._readState(self: ReplayRecorder)
	local frame = math.max(self._frame, 0)
	for player, tracked in self._players do
		local team = self:_teamOf(player)
		if team ~= tracked.team then
			tracked.team = team
			table.insert(self._teams, { f = frame, p = tracked.id, team = team })
		end
		local stats = Leaderstats.read(player)
		table.move(tracked.custom, 1, #tracked.custom, #stats + 1, stats)
		for _, stat in stats do
			local name = Text.clip(stat.name, 50)
			local value = stat.value
			if type(value) == "string" and value ~= "" then
				value = Text.clip(value, 50)
			end
			if tracked.stats[name] ~= value then
				tracked.stats[name] = value
				table.insert(self._stats, { f = frame, p = tracked.id, n = name, v = value })
			end
		end
	end
end

function ReplayRecorder._flush(self: ReplayRecorder)
	local frames = self._frame - self._chunkStart + 1
	if frames <= 0 then
		return
	end
	local objects, gone, map, shapes = self._world:drain()
	self._uploader:send({
		seq = self._seq,
		f0 = self._chunkStart,
		n = frames,
		players = self._newPlayers,
		objects = objects,
		gone = gone,
		tracks = self._encoder:flush(),
		events = self._events,
		stats = self._stats,
		teams = self._teams,
		health = self._health,
		held = self._held,
		shots = self._shots,
		uses = self._uses,
		map = map,
		shapes = shapes,
	})
	self._seq += 1
	self._newPlayers = {}
	self._events = {}
	self._stats = {}
	self._teams = {}
	self._health = {}
	self._held = {}
	self._shots = {}
	self._uses = {}
end

return ReplayRecorder
