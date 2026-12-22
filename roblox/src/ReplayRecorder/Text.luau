--!strict
-- Text from the game can be long, empty or contain invalid bytes, and any of
-- those would make the server refuse the whole chunk.

local Text = {}

function Text.clip(text: string, max: number): string
	local length = utf8.len(text)
	if not length or length == 0 then
		return "?"
	end
	if length > max then
		return string.sub(text, 1, (utf8.offset(text, max + 1) :: number) - 1)
	end
	return text
end

return Text
