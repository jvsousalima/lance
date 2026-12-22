--!strict
-- Encodes positions in the v1 replay format (see shared/format.ts).
-- Uses no Roblox API, so it also runs in the tests, outside Studio.

-- Only objects have pitch and roll: players always stand upright.
export type Pose = { x: number, y: number, z: number, yaw: number, pitch: number?, roll: number? }
export type Track = { p: number, s: number, d: { number } }

type OpenTrack = { track: Track, nextFrame: number, last: { number }, idle: number }

local POSITION_SCALE = 10
-- An object that stays still for more frames than this stops taking up space.
local IDLE_FRAMES = 5

local Encoder = {}
Encoder.__index = Encoder

type Fields = {
	_tracks: { Track },
	_open: { [number]: OpenTrack },
	_rest: { [number]: { number } }, -- last position of each object
}

export type Encoder = typeof(setmetatable({} :: Fields, Encoder))

local function round(value: number): number
	return math.floor(value + 0.5)
end

local function degrees(radians: number): number
	return round(math.deg(radians)) % 360
end

local function same(a: { number }, b: { number }): boolean
	for i, value in a do
		if b[i] ~= value then
			return false
		end
	end
	return true
end

function Encoder.new(): Encoder
	return setmetatable({ _tracks = {}, _open = {}, _rest = {} } :: Fields, Encoder)
end

-- frame is relative to the start of the chunk. A gap in the sequence opens another track.
function Encoder.push(self: Encoder, id: number, frame: number, pose: Pose)
	local now = {
		round(pose.x * POSITION_SCALE),
		round(pose.y * POSITION_SCALE),
		round(pose.z * POSITION_SCALE),
		degrees(pose.yaw),
	}
	local open: OpenTrack? = self._open[id]
	if pose.pitch and pose.roll then
		now[5], now[6] = degrees(pose.pitch), degrees(pose.roll)
		local rest = self._rest[id]
		if rest and same(now, rest) then
			if not open or open.idle >= IDLE_FRAMES then
				return
			end
			open.idle += 1
		elseif open then
			open.idle = 0
		end
		self._rest[id] = now
	end

	if not open or open.nextFrame ~= frame then
		local track: Track = { p = id, s = frame, d = {} }
		table.insert(self._tracks, track)
		open = { track = track, nextFrame = frame, last = table.create(#now, 0), idle = 0 }
		self._open[id] = open :: OpenTrack
	end
	local current = open :: OpenTrack
	local d = current.track.d
	for i, value in now do
		table.insert(d, value - current.last[i])
	end
	current.last = now
	current.nextFrame = frame + 1
end

-- Closes the track: the next position of this player or object starts from scratch.
function Encoder.close(self: Encoder, id: number)
	self._open[id] = nil
	self._rest[id] = nil
end

-- Returns the tracks of this chunk and starts over.
function Encoder.flush(self: Encoder): { Track }
	local tracks = self._tracks
	self._tracks = {}
	self._open = {}
	return tracks
end

return Encoder
