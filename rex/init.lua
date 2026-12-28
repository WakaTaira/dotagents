-- Rex の設定。Rex サーバーのあるマシンで読まれ、変更後は rex config reload で反映する。

local home = os.getenv("HOME") or os.getenv("USERPROFILE")
local handoff = home .. "/.config/dotagents/pub/handoff/src/main.ts"
local NEEDS_CONFIRM = 3

local function run_handoff(ctx, target, force)
  local argv = { "bun", handoff, target, "--block", ctx.block_id }
  if force then argv[#argv + 1] = "--force" end
  -- サーバーの PATH には bun や各 AI が無いことがあるため、ログインシェルの PATH で動かす。
  local shell = os.getenv("SHELL")
  if shell then
    table.insert(argv, 1, 'exec "$0" "$@"')
    table.insert(argv, 1, "-lc")
    table.insert(argv, 1, shell)
  end
  local r, err = rex.exec(argv, { timeout = 40 })
  if r == nil then error(err, 0) end
  return r
end

-- 前面のペインで動いている AI の会話を、別の AI へ引き継いで画面を入れ替える。
-- AI を介さないため、元の AI のサービスが落ちていても使える。
for target, title in pairs({ claude = "Claude", codex = "Codex", agy = "agy" }) do
  rex.action{
    name        = "handoff_" .. target,
    title       = title .. " へ引き継ぐ",
    description = "今の AI の会話を " .. title .. " へ引き継ぎ、画面を入れ替える",
    keywords    = "handoff hikitsugi " .. target,
    run         = function(ctx)
      local r = run_handoff(ctx, target, false)
      if r.code == NEEDS_CONFIRM then
        local items = { { id = "stop", title = "やめる" }, { id = "go", title = "止めて引き継ぐ" } }
        for line in r.stdout:gmatch("%- ([^\r\n]+)") do
          items[1].subtitle = (items[1].subtitle and items[1].subtitle .. " / " or "動作中: ") .. line
        end
        if rex.ui.pick{ title = "動いている作業が止まる", items = items } ~= "go" then return end
        r = run_handoff(ctx, target, true)
      end
      if not r.ok then error(r.stdout .. r.stderr, 0) end
    end,
  }
end
