-- Run by test/luau-contract.test.ts with Lune.
local process = require("@lune/process")
local serde = require("@lune/serde")
local stdio = require("@lune/stdio")
local Encoder = require("../roblox/src/ReplayRecorder/Encoder")

local encoder = Encoder.new()
for _, step in serde.decode("json", process.env.LANCE_FIXTURE) do
	if step.close then
		encoder:close(step.player)
	else
		encoder:push(step.player, step.frame, step.pose)
	end
end
stdio.write(serde.encode("json", encoder:flush()))
