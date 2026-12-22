--!strict
-- Upload queue: one request at a time, in order, with retries.

local HttpService = game:GetService("HttpService")

local MAX_QUEUE = 60
local MAX_ATTEMPTS = 6

local Uploader = {}
Uploader.__index = Uploader

type Fields = {
	_url: string,
	_authorization: any, -- Secret (or string, in Studio)
	_matchId: string?,
	_queue: { string },
	_busy: boolean,
	_failed: boolean,
}

export type Uploader = typeof(setmetatable({} :: Fields, Uploader))

function Uploader.new(url: string, authorization: any): Uploader
	return setmetatable(
		{
			_url = (string.gsub(url, "/+$", "")),
			_authorization = authorization,
			_matchId = nil,
			_queue = {},
			_busy = false,
			_failed = false,
		} :: Fields,
		Uploader
	)
end

-- Blocks until it succeeds or gives up. Returns the response body.
function Uploader._post(self: Uploader, path: string, body: string): string?
	for attempt = 1, MAX_ATTEMPTS do
		local ok, response = pcall(function()
			return HttpService:RequestAsync({
				Url = self._url .. path,
				Method = "POST",
				Headers = {
					["Content-Type"] = "application/json",
					["Authorization"] = self._authorization,
				},
				Body = body,
				Compress = Enum.HttpCompression.Gzip,
			})
		end)
		if ok and response.Success then
			return response.Body
		end
		-- A 4xx error (except 408 and 429) is a problem with the request: retrying will not help.
		local status = if ok then response.StatusCode else 0
		if status >= 400 and status < 500 and status ~= 408 and status ~= 429 then
			warn(`[ReplayRecorder] {path} recusado ({status}): {response.Body}`)
			return nil
		end
		if attempt < MAX_ATTEMPTS then
			task.wait(math.min(2 ^ attempt, 30) + math.random())
		else
			warn(`[ReplayRecorder] Gave up on {path}: {if ok then status else response}`)
		end
	end
	return nil
end

function Uploader.start(self: Uploader, header: any): string?
	local body = self:_post("/api/matches", HttpService:JSONEncode(header))
	if not body then
		self._failed = true
		self._queue = {}
		return nil
	end
	self._matchId = HttpService:JSONDecode(body).id
	self:_drain()
	return self._matchId
end

function Uploader.send(self: Uploader, chunk: any)
	if self._failed then
		return
	end
	if #self._queue >= MAX_QUEUE then
		-- Chunks are independent: losing the oldest one only leaves a gap.
		table.remove(self._queue, 1)
		warn("[ReplayRecorder] Fila cheia; trecho mais antigo descartado.")
	end
	table.insert(self._queue, HttpService:JSONEncode(chunk))
	self:_drain()
end

function Uploader._drain(self: Uploader)
	if self._busy or not self._matchId then
		return
	end
	self._busy = true
	task.spawn(function()
		while #self._queue > 0 do
			local body = table.remove(self._queue, 1) :: string
			self:_post(`/api/matches/{self._matchId}/chunks`, body)
		end
		self._busy = false
	end)
end

-- Waits for the queue to drain (up to the deadline) and finishes the match.
function Uploader.finish(self: Uploader, timeout: number)
	local deadline = os.clock() + timeout
	while (self._busy or #self._queue > 0) and not self._failed and os.clock() < deadline do
		task.wait(0.1)
	end
	if self._matchId and os.clock() < deadline then
		self:_post(`/api/matches/{self._matchId}/finish`, "{}")
	end
end

return Uploader
