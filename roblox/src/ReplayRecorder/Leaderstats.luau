--!strict
-- Reads the standard Roblox leaderboard (the "leaderstats" folder of each player).

export type Stat = { name: string, value: number | string }

local Leaderstats = {}

type Entry = { stat: Stat, primary: boolean, priority: number, order: number }

local function read(instance: Instance): (number | string)?
	if instance:IsA("IntValue") or instance:IsA("NumberValue") then
		local value = instance.Value
		-- NaN and infinity do not exist in JSON.
		if value ~= value or math.abs(value) == math.huge then
			return nil
		end
		return math.floor(value * 100 + 0.5) / 100
	elseif instance:IsA("StringValue") then
		return instance.Value
	elseif instance:IsA("BoolValue") then
		return if instance.Value then "yes" else "no"
	end
	return nil
end

-- Same order as the player list: IsPrimary, then Priority, then creation.
function Leaderstats.read(player: Player): { Stat }
	local folder = player:FindFirstChild("leaderstats")
	if not folder then
		return {}
	end
	local entries: { Entry } = {}
	for order, child in folder:GetChildren() do
		local value = read(child)
		if value ~= nil then
			local primary = child:FindFirstChild("IsPrimary")
			local priority = child:FindFirstChild("Priority")
			table.insert(entries, {
				stat = { name = child.Name, value = value },
				primary = primary ~= nil and primary:IsA("BoolValue") and primary.Value,
				priority = if priority and (priority:IsA("NumberValue") or priority:IsA("IntValue"))
					then priority.Value
					else 0,
				order = order,
			})
		end
	end
	table.sort(entries, function(a, b)
		if a.primary ~= b.primary then
			return a.primary
		elseif a.priority ~= b.priority then
			return a.priority > b.priority
		end
		return a.order < b.order
	end)
	local stats: { Stat } = {}
	for i, entry in entries do
		stats[i] = entry.stat
	end
	return stats
end

return Leaderstats
