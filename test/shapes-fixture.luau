-- Run by test/luau-contract.test.ts with Lune.
local stdio = require("@lune/stdio")
local Shapes = require("../roblox/src/ReplayRecorder/Shapes")

for level = 0, 85 do
	stdio.write(Shapes.level(level / 85))
end
stdio.write(" ")
