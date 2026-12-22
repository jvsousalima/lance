--!strict
--[[
	What a player is holding and when they use it.

	A gun almost always keeps its ammo in an attribute or value inside the Tool.
	When it drops, a shot was fired: this catches even automatic weapons, where the
	player clicks only once. Without ammo, the click counts (Tool.Activated).
]]

local COUNTERS = { "ammo", "bullet", "municao", "munição", "balas", "clip", "mag", "rounds", "shots" }
-- Capacity, reserve and settings also have "ammo" in their names, but are not the magazine.
local NOT_COUNTERS = {
	"max",
	"size",
	"capacity",
	"reserve",
	"stored",
	"total",
	"type",
	"per",
	"speed",
	"spread",
	"damage",
	"time",
	"image",
	"magn",
	"magi",
	"limit",
}

local Hand = {}
Hand.__index = Hand

type Fields = {
	_onUse: () -> (),
	_tool: Tool?,
	_counter: (() -> number?)?,
	_last: number?,
	_activated: RBXScriptConnection?,
}

export type Hand = typeof(setmetatable({} :: Fields, Hand))

function Hand.new(onUse: () -> ()): Hand
	return setmetatable(
		{ _onUse = onUse, _tool = nil, _counter = nil, _last = nil, _activated = nil } :: Fields,
		Hand
	)
end

function Hand.isCounter(name: string): boolean
	local lower = string.lower(name)
	for _, word in NOT_COUNTERS do
		if string.find(lower, word, 1, true) then
			return false
		end
	end
	for _, word in COUNTERS do
		if string.find(lower, word, 1, true) then
			return true
		end
	end
	return false
end

local function findCounter(tool: Tool): (() -> number?)?
	for name, value in tool:GetAttributes() do
		if type(value) == "number" and Hand.isCounter(name) then
			return function()
				local now = tool:GetAttribute(name)
				return if type(now) == "number" then now else nil
			end
		end
	end
	for _, child in tool:GetDescendants() do
		if (child:IsA("IntValue") or child:IsA("NumberValue")) and Hand.isCounter(child.Name) then
			return function()
				return child.Value
			end
		end
	end
	return nil
end

-- Called every frame. Returns the name of what is being held, or nil.
function Hand.read(self: Hand, character: Model?): string?
	local tool = if character then character:FindFirstChildOfClass("Tool") else nil
	if tool ~= self._tool then
		self:clear()
		self._tool = tool
		if tool then
			local counter = findCounter(tool)
			self._counter = counter
			if counter then
				self._last = counter()
			else
				self._activated = tool.Activated:Connect(self._onUse)
			end
		end
	end
	local counter = self._counter
	if counter then
		local now = counter()
		if now and self._last and now < self._last then
			self._onUse()
		end
		self._last = now
	end
	return if tool then tool.Name else nil
end

function Hand.clear(self: Hand)
	if self._activated then
		self._activated:Disconnect()
	end
	self._tool, self._counter, self._last, self._activated = nil, nil, nil, nil
end

return Hand
