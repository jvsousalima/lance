--!strict
-- Takes a "snapshot" of the scenery for the viewer to draw.

-- m is the number of the measured shape (see Shapes), when the part is a mesh.
export type Part = { k: string, p: { number }, r: { number }, d: { number }, c: string, m: number? }
export type TerrainGrid = {
	x: number,
	z: number,
	step: number,
	n: number,
	h: { number },
	c: { number },
	colors: { string },
}

local TERRAIN_POINTS = 128
local TERRAIN_MIN_STEP = 4
local TERRAIN_SIDE = 1024 -- when there are no parts to tell where the game takes place
local ROWS_PER_FRAME = 4
local NO_GROUND = -99999

local MapSnapshot = {}

function MapSnapshot.round(value: number, places: number): number
	local scale = 10 ^ places
	return math.floor(value * scale + 0.5) / scale
end

local round = MapSnapshot.round

function MapSnapshot.kindOf(part: BasePart): string
	if part:IsA("WedgePart") then
		return "w"
	elseif part:IsA("Part") then
		if part.Shape == Enum.PartType.Ball then
			return "s"
		elseif part.Shape == Enum.PartType.Cylinder then
			return "c"
		elseif part.Shape == Enum.PartType.Wedge then
			return "w"
		end
	end
	return "b"
end

-- With offset, the position is relative to the part that leads the object.
function MapSnapshot.describe(part: BasePart, shape: number?, offset: CFrame?): Part
	local cframe, size = offset or part.CFrame, part.Size
	local position = cframe.Position
	local rx, ry, rz = cframe:ToEulerAnglesYXZ()
	return {
		k = MapSnapshot.kindOf(part),
		p = { round(position.X, 2), round(position.Y, 2), round(position.Z, 2) },
		r = { round(math.deg(rx), 1), round(math.deg(ry), 1), round(math.deg(rz), 1) },
		d = { round(size.X, 2), round(size.Y, 2), round(size.Z, 2) },
		c = part.Color:ToHex(),
		m = shape,
	}
end

-- Where the game takes place: around the parts, ignoring the few that are far away.
local function region(parts: { Part }, fallback: Vector3): (number, number, number)
	if #parts < 20 then
		return fallback.X, fallback.Z, TERRAIN_SIDE
	end
	local function range(axis: number): (number, number)
		local values = table.create(#parts)
		for i, part in parts do
			values[i] = part.p[axis]
		end
		table.sort(values)
		local cut = #values // 50
		return values[1 + cut], values[#values - cut]
	end
	local x0, x1 = range(1)
	local z0, z1 = range(3)
	local side = math.clamp(math.max(x1 - x0, z1 - z0) + 160, 256, 4096)
	return (x0 + x1) / 2, (z0 + z1) / 2, side
end

-- Terrain seen from above, as a grid. Takes a few frames, so the game does not freeze.
function MapSnapshot.terrain(parts: { Part }, center: Vector3): TerrainGrid?
	local terrain = workspace.Terrain
	if terrain:CountCells() == 0 then
		return nil
	end
	local params = RaycastParams.new()
	params.FilterType = Enum.RaycastFilterType.Include
	params.FilterDescendantsInstances = { terrain }
	params.IgnoreWater = false

	local centerX, centerZ, side = region(parts, center)
	local step = math.max(TERRAIN_MIN_STEP, math.ceil(side / (TERRAIN_POINTS - 1)))
	local half = (TERRAIN_POINTS - 1) * step / 2
	local x0 = math.floor(centerX - half)
	local z0 = math.floor(centerZ - half)
	local heights = table.create(TERRAIN_POINTS * TERRAIN_POINTS, NO_GROUND)
	local colors = table.create(TERRAIN_POINTS * TERRAIN_POINTS, 0)
	local palette: { string } = {}
	local slots: { [Enum.Material]: number } = {}
	local hits = 0
	for row = 0, TERRAIN_POINTS - 1 do
		if row % ROWS_PER_FRAME == ROWS_PER_FRAME - 1 then
			task.wait()
		end
		for col = 0, TERRAIN_POINTS - 1 do
			local from = Vector3.new(x0 + col * step, center.Y + 2000, z0 + row * step)
			local hit = workspace:Raycast(from, Vector3.new(0, -4000, 0), params)
			if hit then
				local slot = slots[hit.Material]
				if not slot then
					local color = if hit.Material == Enum.Material.Water
						then terrain.WaterColor
						else terrain:GetMaterialColor(hit.Material)
					table.insert(palette, color:ToHex())
					slot = #palette - 1
					slots[hit.Material] = slot
				end
				local i = row * TERRAIN_POINTS + col + 1
				heights[i] = math.floor(hit.Position.Y * 10 + 0.5)
				colors[i] = slot
				hits += 1
			end
		end
	end
	if hits == 0 then
		return nil
	end
	return {
		x = x0,
		z = z0,
		step = step,
		n = TERRAIN_POINTS,
		h = heights,
		c = colors,
		colors = palette,
	}
end

return MapSnapshot
