--!strict
--[[
	Measures the shape of meshes (MeshPart) and unions, so that a curved track does
	not become a solid box in the replay.

	Each model is measured once, on an isolated copy: rays parallel to the vertical
	axis tell where the part starts and ends in each cell of a grid. Measuring takes
	a few frames, and the result goes out in whichever chunk comes next. Without it,
	the viewer draws the box.

	Rays see the collision, not the render mesh. Meshes with simplified collision
	are loaded again with detailed collision, just to be measured.
]]

-- h has two characters per cell: top and base along axis a.
export type Shape = { i: number, a: number, u: number, v: number, d: { number }, h: string }
-- meshId is set until the detailed mesh has been loaded.
type Job = { id: number, copy: BasePart?, meshId: string?, size: Vector3, axis: number }

local MAX_SHAPES = 500
local MAX_LOADING = 4
local MIN_SIZE = 2 -- smaller than this, the box is good enough
local MAX_CELLS = 48
local FRAME_BUDGET = 0.002 -- seconds per frame
local MAX_BYTES = 200000 -- per chunk
local LEVELS = 85
local EMPTY = " "
local BOX_SHARE = 0.9 -- anything filling more of its box than this is a box
local THIN_SHARE = 0.15 -- with fewer cells hit than this, the part is thin

local Shapes = {}
Shapes.__index = Shapes

type Fields = {
	_ids: { [string]: number },
	_count: number,
	_queue: { Job },
	_ready: { Shape },
	_working: boolean,
	_stopped: boolean,
	_loading: number,
}

export type Shapes = typeof(setmetatable({} :: Fields, Shapes))

function Shapes.new(): Shapes
	return setmetatable(
		{
			_ids = {},
			_count = 0,
			_queue = {},
			_ready = {},
			_working = false,
			_stopped = false,
			_loading = 0,
		} :: Fields,
		Shapes
	)
end

-- From 0 (base of the box) to 1 (top), as a character JSON does not need to escape.
function Shapes.level(value: number): string
	local code = 40 + math.floor(math.clamp(value, 0, 1) * LEVELS + 0.5)
	return string.char(if code >= 92 then code + 1 else code)
end

-- The axis of the part closest to vertical.
local function uprightAxis(cframe: CFrame): number
	local x, y, z = math.abs(cframe.XVector.Y), math.abs(cframe.YVector.Y), math.abs(cframe.ZVector.Y)
	if y >= x - 0.01 and y >= z - 0.01 then
		return 1
	end
	return if x > z then 0 else 2
end

local function keyOf(part: TriangleMeshPart): string
	if part:IsA("MeshPart") then
		return part.MeshId
	end
	-- Unions have no identifier; copies share the same name and size.
	return `{part.Name}/{part.Size}`
end

-- Number of the part's shape, or nil when the box is good enough.
function Shapes.of(self: Shapes, part: BasePart): number?
	if self._stopped or not part:IsA("TriangleMeshPart") or part.Size.Magnitude < MIN_SIZE then
		return nil
	end
	local fidelity = part.CollisionFidelity
	local isBox = fidelity == Enum.CollisionFidelity.Box
	local meshId = if part:IsA("MeshPart") and (isBox or fidelity == Enum.CollisionFidelity.Hull)
		then part.MeshId
		else nil
	if (isBox and not meshId) or meshId == "" then
		return nil
	end
	local axis = uprightAxis(part.CFrame)
	local key = `{axis}/{keyOf(part)}`
	local known = self._ids[key]
	if known then
		return known
	end
	if self._count >= MAX_SHAPES then
		return nil
	end
	local id = self._count
	self._count += 1
	self._ids[key] = id
	table.insert(self._queue, {
		id = id,
		copy = if meshId then nil else Instance.fromExisting(part) :: BasePart,
		meshId = meshId,
		size = part.Size,
		axis = axis,
	})
	if not self._working then
		self._working = true
		task.spawn(function()
			self:_work()
		end)
	end
	return id
end

function Shapes._work(self: Shapes)
	local stage = Instance.new("WorldModel")
	stage.Name = "ReplayRecorderShapes"
	-- Rays only work inside the game. Nothing in ServerStorage is replicated.
	stage.Parent = game:GetService("ServerStorage")
	local startedAt = os.clock()
	local function pause()
		if os.clock() - startedAt >= FRAME_BUDGET then
			task.wait()
			startedAt = os.clock()
		end
	end
	while not self._stopped and (#self._queue > 0 or self._loading > 0) do
		local job = table.remove(self._queue, 1)
		if job and job.copy then
			local shape = Shapes._measure(job, job.copy, stage, pause)
			job.copy:Destroy()
			if shape then
				table.insert(self._ready, shape)
			end
		elseif job and self._loading < MAX_LOADING then
			task.spawn(function()
				self:_load(job)
			end)
		else
			if job then
				table.insert(self._queue, job)
			end
			task.wait()
		end
	end
	stage:Destroy()
	self._working = false
end

function Shapes._load(self: Shapes, job: Job)
	self._loading += 1
	local ok, mesh = pcall(function()
		return game:GetService("AssetService"):CreateMeshPartAsync(Content.fromUri(job.meshId :: string), {
			CollisionFidelity = Enum.CollisionFidelity.Default,
		})
	end)
	self._loading -= 1
	-- Fails when the game has no permission to use the mesh: the box stays.
	if ok and not self._stopped then
		mesh.Size = job.size
		job.copy, job.meshId = mesh, nil
		table.insert(self._queue, job)
	end
end

function Shapes._measure(job: Job, copy: BasePart, stage: WorldModel, pause: () -> ()): Shape?
	local axis = job.axis
	-- No tags and no collision with anything: the game does not notice the copy.
	for _, tag in copy:GetTags() do
		copy:RemoveTag(tag)
	end
	copy.Anchored = true
	copy.CanQuery = true
	copy.CanTouch = false
	copy.CollisionGroup = "Default"
	copy.CFrame = CFrame.identity
	copy.Parent = stage

	local size = copy.Size
	local sizes = { size.X, size.Y, size.Z }
	local units = { Vector3.xAxis, Vector3.yAxis, Vector3.zAxis }
	local up, height = units[axis + 1], sizes[axis + 1]
	local first = if axis == 0 then 2 else 1
	local second = if axis == 2 then 2 else 3
	local longest = math.max(sizes[first], sizes[second])
	local cell = longest / math.clamp(math.ceil(math.sqrt(longest) * 2.5), 6, MAX_CELLS)
	local nu = math.max(math.ceil(sizes[first] / cell), 2)
	local nv = math.max(math.ceil(sizes[second] / cell), 2)
	local du, dv = sizes[first] / nu, sizes[second] / nv
	local reach = height / 2 + 0.5
	local block = units[first] * math.max(du, 0.05) + units[second] * math.max(dv, 0.05) + up * 0.05

	local function center(row: number, col: number): Vector3
		return units[first] * ((col + 0.5) * du - sizes[first] / 2)
			+ units[second] * ((row + 0.5) * dv - sizes[second] / 2)
	end

	-- The ray is exact, but it misses thin things such as a guard rail. Only then is it
	-- worth switching to a block the size of the cell, which fattens the outline.
	local hits = 0
	for row = 0, nv - 1 do
		for col = 0, nu - 1 do
			pause()
			if stage:Raycast(center(row, col) + up * reach, up * (-2 * reach)) then
				hits += 1
			end
		end
	end
	local thin = hits < nu * nv * THIN_SHARE

	-- Distance from the center of the part to the surface, coming from outside.
	local function surface(at: Vector3, side: number): number?
		local from, direction = at + up * (reach * side), up * (-2 * reach * side)
		local hit = stage:Raycast(from, direction)
			or (if thin then stage:Blockcast(CFrame.new(from), block, direction) else nil)
		return if hit then (reach - hit.Distance) * side else nil
	end

	local out: { string } = table.create(nu * nv * 2)
	local filled = 0
	for row = 0, nv - 1 do
		for col = 0, nu - 1 do
			pause()
			local at = center(row, col)
			local top = surface(at, 1)
			local bottom = if top then surface(at, -1) else nil
			if top and bottom then
				local high = if height > 0.05 then math.clamp(top / height + 0.5, 0, 1) else 1
				local low = if height > 0.05 then math.clamp(bottom / height + 0.5, 0, high) else 0
				filled += high - low
				table.insert(out, Shapes.level(high))
				table.insert(out, Shapes.level(low))
			else
				table.insert(out, EMPTY)
				table.insert(out, EMPTY)
			end
		end
	end
	local share = filled / (nu * nv)
	if share == 0 or share > BOX_SHARE then
		return nil
	end
	local function round(value: number): number
		return math.floor(value * 100 + 0.5) / 100
	end
	return {
		i = job.id,
		a = axis,
		u = nu,
		v = nv,
		d = { round(size.X), round(size.Y), round(size.Z) },
		h = table.concat(out),
	}
end

-- Shapes finished since the last call, without exceeding the request size.
function Shapes.drain(self: Shapes): { Shape }
	local out: { Shape } = {}
	local bytes = 0
	while #self._ready > 0 and bytes < MAX_BYTES do
		local shape = table.remove(self._ready, 1) :: Shape
		bytes += #shape.h
		table.insert(out, shape)
	end
	return out
end

function Shapes.stop(self: Shapes)
	self._stopped = true
	for _, job in self._queue do
		if job.copy then
			job.copy:Destroy()
		end
	end
	table.clear(self._queue)
end

return Shapes
