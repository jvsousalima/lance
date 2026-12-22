--!strict
-- Test place: the same court as the football example, playable.
-- Push the ball into one of the goals. The replay records for two minutes.

local CollectionService = game:GetService("CollectionService")
local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local ServerScriptService = game:GetService("ServerScriptService")
local Teams = game:GetService("Teams")

local ReplayRecorder = require(ServerScriptService.ReplayRecorder)
local mapData = require(script.Map) :: any

local LOCAL_URL = "http://localhost:5173"
local LOCAL_KEY = "dev-key" -- only valid for the development server
local MATCH_SECONDS = 120
local GOAL_X = 61

local function buildMap()
	local folder = Instance.new("Folder")
	folder.Name = mapData.name
	for _, data in mapData.parts do
		local part = Instance.new("Part")
		if data.k == "c" then
			part.Shape = Enum.PartType.Cylinder
		end
		local r = data.r or { 0, 0, 0 }
		part.Anchored = true
		part.TopSurface = Enum.SurfaceType.Smooth
		part.BottomSurface = Enum.SurfaceType.Smooth
		part.Size = Vector3.new(data.d[1], data.d[2], data.d[3])
		part.CFrame = CFrame.new(data.p[1], data.p[2], data.p[3])
			* CFrame.fromEulerAnglesYXZ(math.rad(r[1]), math.rad(r[2]), math.rad(r[3]))
		part.Color = Color3.fromHex(data.c)
		part.Parent = folder
	end
	folder.Parent = workspace
end

local function addTeam(name: string, color: BrickColor, x: number)
	local team = Instance.new("Team")
	team.Name = name
	team.TeamColor = color
	team.Parent = Teams

	local spawnPoint = Instance.new("SpawnLocation")
	spawnPoint.Anchored = true
	spawnPoint.CanCollide = false
	spawnPoint.Neutral = false
	spawnPoint.TeamColor = color
	spawnPoint.Transparency = 1
	spawnPoint.Size = Vector3.new(8, 1, 30)
	spawnPoint.Position = Vector3.new(x, 0.5, 0)
	spawnPoint.Parent = workspace
end

local function addBall(): Part
	local ball = Instance.new("Part")
	ball.Name = "Ball"
	ball.Shape = Enum.PartType.Ball
	ball.Size = Vector3.one * 4
	ball.Color = Color3.fromHex("fffdf5")
	ball.TopSurface = Enum.SurfaceType.Smooth
	ball.BottomSurface = Enum.SurfaceType.Smooth
	ball.CustomPhysicalProperties = PhysicalProperties.new(0.15, 0.3, 0.7)
	ball.Position = Vector3.new(0, 6, 0)
	ball.Parent = workspace
	CollectionService:AddTag(ball, "Lance")
	return ball
end

local function addLeaderstats(player: Player)
	local folder = Instance.new("Folder")
	folder.Name = "leaderstats"
	local goals = Instance.new("IntValue")
	goals.Name = "Goals"
	goals.Parent = folder
	folder.Parent = player
end

buildMap()
addTeam("Pitanga", BrickColor.new("Bright red"), -30)
addTeam("Oceano", BrickColor.new("Bright blue"), 30)
local ball = addBall()
Players.PlayerAdded:Connect(addLeaderstats)
for _, player in Players:GetPlayers() do
	if not player:FindFirstChild("leaderstats") then
		addLeaderstats(player)
	end
end

if #Players:GetPlayers() == 0 then
	Players.PlayerAdded:Wait()
end

local inStudio = RunService:IsStudio()
local recorder = ReplayRecorder.new({
	url = if inStudio then LOCAL_URL else "https://YOUR-PROJECT.vercel.app",
	key = if inStudio then LOCAL_KEY else HttpService:GetSecret("LANCE_KEY"),
	title = "Court test",
})

local lastTouch: Player? = nil
ball.Touched:Connect(function(hit)
	local player = Players:GetPlayerFromCharacter(hit.Parent)
	if player then
		lastTouch = player
	end
end)

local scored = false
RunService.Heartbeat:Connect(function()
	if scored or math.abs(ball.Position.X) < GOAL_X + 1 then
		return
	end
	scored = true
	if lastTouch then
		local folder = lastTouch:FindFirstChild("leaderstats")
		local goals = folder and folder:FindFirstChild("Goals")
		if goals and goals:IsA("IntValue") then
			goals.Value += 1
		end
		recorder:mark("scored a goal", lastTouch)
	else
		recorder:mark("Unclaimed goal")
	end
	task.wait(2)
	ball.AssemblyLinearVelocity = Vector3.zero
	ball.AssemblyAngularVelocity = Vector3.zero
	ball.Position = Vector3.new(0, 10, 0)
	scored = false
end)

recorder:start()
task.wait(MATCH_SECONDS)
recorder:stop()
