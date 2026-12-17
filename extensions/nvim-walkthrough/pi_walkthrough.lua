local M = {}

local uv = vim.uv or vim.loop
local ns = vim.api.nvim_create_namespace("pi_walkthrough")
local anchor_ns = vim.api.nvim_create_namespace("pi_walkthrough_anchors")

local instance_id = string.format("%d-%d", vim.fn.getpid(), math.random(100000, 999999))

local state = {
  server = nil,
  socket_path = nil,
  meta_path = nil,
  root = nil,
  active = false,
  title = "",
  summary = nil,
  stops = {},
  index = 1,
  annotations = true,
  panel_buf = nil,
  panel_win = nil,
  code_win = nil,
  extmarks = {}, -- stop_index -> { bufnr, start_id, end_id }
}

local function get_dir()
  local env = vim.env.PI_NVIM_WALKTHROUGH_DIR
  if env and env ~= "" then
    return env
  end
  return vim.fn.expand("~/.pi/nvim-walkthrough")
end

local function find_root()
  local cwd = uv.cwd()
  if not cwd then
    return nil
  end
  local dir = cwd
  while true do
    if uv.fs_stat(dir .. "/.git") then
      return uv.fs_realpath(dir) or dir
    end
    local parent = vim.fn.fnamemodify(dir, ":h")
    if parent == dir then
      return uv.fs_realpath(cwd) or cwd
    end
    dir = parent
  end
end

local function is_inside(root, path)
  if not root or not path then
    return false
  end
  local norm_root = root:gsub("/+$", "")
  local norm_path = path:gsub("/+$", "")
  if norm_path == norm_root then
    return false
  end
  return norm_path:sub(1, #norm_root + 1) == norm_root .. "/"
end

local function resolve_stop_path(root, rel_path)
  if not root or type(rel_path) ~= "string" or rel_path == "" then
    return nil
  end
  if rel_path:sub(1, 1) == "/" then
    return nil
  end
  local candidate = root .. "/" .. rel_path
  local real = uv.fs_realpath(candidate)
  if not real or not is_inside(root, real) then
    return nil
  end
  local stat = uv.fs_stat(real)
  if not stat or stat.type ~= "file" then
    return nil
  end
  return real
end

local function touch_meta()
  if not state.meta_path then
    return
  end
  local now = os.time()
  pcall(uv.fs_utime, state.meta_path, now, now)
end

local function clear_highlights()
  for _, bufnr in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_valid(bufnr) then
      vim.api.nvim_buf_clear_namespace(bufnr, ns, 0, -1)
    end
  end
end

local function clear_anchors()
  for _, bufnr in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_valid(bufnr) then
      vim.api.nvim_buf_clear_namespace(bufnr, anchor_ns, 0, -1)
    end
  end
  state.extmarks = {}
end

local excluded_filetypes = {
  ["neo-tree"] = true,
  ["OverseerList"] = true,
  ["Trouble"] = true,
  ["qf"] = true,
  ["help"] = true,
}

local function is_code_win(win)
  if not win or not vim.api.nvim_win_is_valid(win) or win == state.panel_win then
    return false
  end
  local cfg = vim.api.nvim_win_get_config(win)
  if cfg.relative and cfg.relative ~= "" then
    return false
  end
  local bufnr = vim.api.nvim_win_get_buf(win)
  local bt = vim.bo[bufnr].buftype
  local ft = vim.bo[bufnr].filetype
  if bt ~= "" or excluded_filetypes[ft] then
    return false
  end
  return true
end

local function ensure_code_win()
  if is_code_win(state.code_win) then
    return state.code_win
  end
  local cur = vim.api.nvim_get_current_win()
  if is_code_win(cur) then
    state.code_win = cur
    return cur
  end
  for _, win in ipairs(vim.api.nvim_list_wins()) do
    if is_code_win(win) then
      state.code_win = win
      return win
    end
  end
  return nil
end

local function close_panel()
  if state.panel_win and vim.api.nvim_win_is_valid(state.panel_win) then
    pcall(vim.api.nvim_win_close, state.panel_win, true)
  end
  if state.panel_buf and vim.api.nvim_buf_is_valid(state.panel_buf) then
    pcall(vim.api.nvim_buf_delete, state.panel_buf, { force = true })
  end
  state.panel_win = nil
  state.panel_buf = nil
end

local function ensure_highlights()
  vim.api.nvim_set_hl(0, "PiWalkthroughRange", { default = true, link = "Visual" })
  vim.api.nvim_set_hl(0, "PiWalkthroughAnnotation", { default = true, link = "DiagnosticVirtualTextInfo" })
  vim.api.nvim_set_hl(0, "PiWalkthroughBadge", { default = true, link = "Title" })
end

local function get_stop_range(stop, stop_idx, bufnr)
  local line_count = vim.api.nvim_buf_line_count(bufnr)
  local start_line = math.max(1, math.min(stop.line or 1, line_count))
  local end_line = math.max(start_line, math.min(stop.end_line or start_line, line_count))

  local anchor = state.extmarks[stop_idx]
  if anchor and anchor.bufnr == bufnr and vim.api.nvim_buf_is_valid(bufnr) then
    local s_pos = vim.api.nvim_buf_get_extmark_by_id(bufnr, anchor_ns, anchor.start_id, {})
    local e_pos = vim.api.nvim_buf_get_extmark_by_id(bufnr, anchor_ns, anchor.end_id, {})
    if s_pos and #s_pos >= 1 then
      start_line = math.max(1, math.min(s_pos[1] + 1, line_count))
    end
    if e_pos and #e_pos >= 1 then
      end_line = math.max(start_line, math.min(e_pos[1] + 1, line_count))
    end
  end

  return start_line, end_line
end

local function anchor_stop(stop, stop_idx, bufnr)
  local line_count = vim.api.nvim_buf_line_count(bufnr)
  local s = math.max(1, math.min(stop.line or 1, line_count)) - 1
  local e = math.max(s + 1, math.min(stop.end_line or (s + 1), line_count)) - 1
  local start_id = vim.api.nvim_buf_set_extmark(bufnr, anchor_ns, s, 0, {})
  local end_id = vim.api.nvim_buf_set_extmark(bufnr, anchor_ns, e, 0, {})
  state.extmarks[stop_idx] = { bufnr = bufnr, start_id = start_id, end_id = end_id }
end

local function panel_statusline()
  return string.format(
    " %%#Comment#[w ◀ · ]w ▶ · ␣wa ✎ %s · ␣wq ✕%%*",
    state.annotations and "ON" or "OFF"
  )
end

local function render_panel()
  local stop = state.stops[state.index]
  if not stop then
    return
  end

  if not state.panel_buf or not vim.api.nvim_buf_is_valid(state.panel_buf) then
    state.panel_buf = vim.api.nvim_create_buf(false, true)
    vim.bo[state.panel_buf].buftype = "nofile"
    vim.bo[state.panel_buf].bufhidden = "wipe"
    vim.bo[state.panel_buf].swapfile = false
    vim.bo[state.panel_buf].filetype = "markdown"
  end

  if not state.panel_win or not vim.api.nvim_win_is_valid(state.panel_win) then
    local prev_win = ensure_code_win() or vim.api.nvim_get_current_win()
    vim.api.nvim_set_current_win(prev_win)
    vim.cmd("botright vsplit")
    state.panel_win = vim.api.nvim_get_current_win()
    vim.api.nvim_win_set_buf(state.panel_win, state.panel_buf)
    local width = math.max(40, math.min(64, math.floor(vim.o.columns * 0.35)))
    vim.api.nvim_win_set_width(state.panel_win, width)
    vim.wo[state.panel_win].wrap = true
    vim.wo[state.panel_win].linebreak = true
    vim.wo[state.panel_win].number = false
    vim.wo[state.panel_win].relativenumber = false
    vim.wo[state.panel_win].signcolumn = "no"
    vim.wo[state.panel_win].cursorline = false
    vim.wo[state.panel_win].winbar = ""
    vim.wo[state.panel_win].statusline = panel_statusline()

    if state.code_win and vim.api.nvim_win_is_valid(state.code_win) then
      vim.api.nvim_set_current_win(state.code_win)
    end
  end

  local lines = {}
  local kind = string.upper(stop.kind or "context")
  table.insert(lines, string.format("# %s", state.title ~= "" and state.title or "Walkthrough"))
  table.insert(lines, "")
  table.insert(
    lines,
    string.format("**Stop %d/%d** · `[%s]` · `%s:%d`", state.index, #state.stops, kind, stop.path, stop.line)
  )
  table.insert(lines, "")
  table.insert(lines, string.format("## %s", stop.title or ""))
  table.insert(lines, "")

  if stop.body and stop.body ~= "" then
    for line in vim.gsplit(stop.body, "\n", { plain = true }) do
      table.insert(lines, line)
    end
  end

  if state.index == 1 and state.summary and state.summary ~= "" then
    table.insert(lines, "")
    table.insert(lines, "---")
    table.insert(lines, "")
    table.insert(lines, "### Tour Overview")
    table.insert(lines, "")
    for line in vim.gsplit(state.summary, "\n", { plain = true }) do
      table.insert(lines, line)
    end
  end

  if vim.api.nvim_win_is_valid(state.panel_win) then
    vim.wo[state.panel_win].statusline = panel_statusline()
  end

  vim.bo[state.panel_buf].modifiable = true
  vim.api.nvim_buf_set_lines(state.panel_buf, 0, -1, false, lines)
  vim.bo[state.panel_buf].modifiable = false

  if vim.api.nvim_win_is_valid(state.panel_win) then
    pcall(vim.api.nvim_win_set_cursor, state.panel_win, { 1, 0 })
  end
end

local function show_active_stop(opts)
  opts = opts or {}
  if not state.active or #state.stops == 0 then
    return false, "No active walkthrough"
  end

  ensure_highlights()
  clear_highlights()

  state.index = math.max(1, math.min(state.index, #state.stops))
  local stop = state.stops[state.index]
  local abs_path = resolve_stop_path(state.root, stop.path)
  if not abs_path then
    return false, "Walkthrough stop path is missing or outside project root: " .. tostring(stop.path)
  end

  local code_win = ensure_code_win()
  if not code_win then
    local cur = vim.api.nvim_get_current_win()
    vim.cmd("botright vsplit")
    code_win = vim.api.nvim_get_current_win()
    state.code_win = code_win
    if cur and vim.api.nvim_win_is_valid(cur) then
      vim.api.nvim_win_set_buf(code_win, vim.fn.bufadd(abs_path))
    end
  end

  local cur_buf = vim.api.nvim_win_get_buf(code_win)
  local cur_name = vim.api.nvim_buf_get_name(cur_buf)
  local cur_real = cur_name ~= "" and (uv.fs_realpath(cur_name) or cur_name) or ""
  local bufnr = cur_buf

  if cur_real ~= abs_path then
    bufnr = vim.fn.bufadd(abs_path)
    if not vim.api.nvim_buf_is_loaded(bufnr) then
      vim.bo[bufnr].modeline = false
      vim.fn.bufload(bufnr)
    end
    vim.api.nvim_win_set_buf(code_win, bufnr)
  end

  if not state.extmarks[state.index] then
    anchor_stop(stop, state.index, bufnr)
  end

  local start_line, end_line = get_stop_range(stop, state.index, bufnr)
  local line_count = vim.api.nvim_buf_line_count(bufnr)

  for l = start_line, end_line do
    vim.api.nvim_buf_set_extmark(bufnr, ns, l - 1, 0, {
      line_hl_group = "PiWalkthroughRange",
      priority = 100,
    })
  end

  if state.annotations and type(stop.annotations) == "table" then
    for _, ann in ipairs(stop.annotations) do
      if type(ann.line) == "number" and type(ann.text) == "string" and ann.text ~= "" then
        local target_line = math.max(1, math.min(ann.line, line_count))
        local virt_lines = {}
        for part in vim.gsplit(ann.text, "\n", { plain = true }) do
          table.insert(virt_lines, { { "  ↳ " .. part, "PiWalkthroughAnnotation" } })
        end
        vim.api.nvim_buf_set_extmark(bufnr, ns, target_line - 1, 0, {
          virt_lines = virt_lines,
          virt_lines_above = true,
          priority = 110,
        })
      end
    end
  end

  if not opts.keep_cursor then
    vim.api.nvim_set_current_win(code_win)
    pcall(vim.api.nvim_win_set_cursor, code_win, { start_line, 0 })
    vim.cmd("normal! zz")
  end

  render_panel()
  return true
end

local function close_walkthrough()
  state.active = false
  clear_highlights()
  clear_anchors()
  close_panel()
end

local function status_reply()
  return {
    ok = true,
    active = state.active,
    index = state.index,
    total = #state.stops,
    annotations = state.annotations,
  }
end

local function handle_request(req)
  if type(req) ~= "table" then
    return { error = "Invalid walkthrough request" }
  end
  if req.root and state.root and req.root ~= state.root then
    return { error = "Project root mismatch" }
  end

  local action = req.action
  if action == "close" then
    close_walkthrough()
    return { ok = true, active = false, index = 0, total = 0, annotations = state.annotations }
  elseif action == "load" then
    if type(req.stops) ~= "table" or #req.stops == 0 then
      return { error = "load requires at least one stop" }
    end
    state.active = true
    state.title = type(req.title) == "string" and req.title or "Walkthrough"
    state.summary = type(req.summary) == "string" and req.summary or nil
    state.stops = req.stops
    state.index = type(req.index) == "number" and req.index or 1
    if type(req.annotations) == "boolean" then
      state.annotations = req.annotations
    else
      state.annotations = true
    end
    state.extmarks = {}
    local ok, err = show_active_stop()
    if not ok then
      return { error = err }
    end
    return status_reply()
  elseif action == "append" then
    if not state.active then
      return status_reply()
    end
    if type(req.stops) ~= "table" or #req.stops == 0 then
      return { error = "append requires at least one stop" }
    end
    local first_new = #state.stops + 1
    for _, s in ipairs(req.stops) do
      table.insert(state.stops, s)
    end
    if req.goto_first_new then
      state.index = first_new
    end
    local ok, err = show_active_stop()
    if not ok then
      return { error = err }
    end
    return status_reply()
  elseif action == "update" then
    if not state.active then
      return status_reply()
    end
    if type(req.title) == "string" then
      state.title = req.title
    end
    if type(req.summary) == "string" then
      state.summary = req.summary
    end
    if type(req.annotations) == "boolean" then
      state.annotations = req.annotations
    end
    if type(req.stops) == "table" and #req.stops > 0 then
      state.stops = req.stops
      state.extmarks = {}
    end
    local ok, err = show_active_stop()
    if not ok then
      return { error = err }
    end
    return status_reply()
  elseif action == "next" then
    if not state.active then
      return status_reply()
    end
    if state.index < #state.stops then
      state.index = state.index + 1
    end
    local ok, err = show_active_stop()
    if not ok then
      return { error = err }
    end
    return status_reply()
  elseif action == "prev" then
    if not state.active then
      return status_reply()
    end
    if state.index > 1 then
      state.index = state.index - 1
    end
    local ok, err = show_active_stop()
    if not ok then
      return { error = err }
    end
    return status_reply()
  elseif action == "goto" then
    if not state.active then
      return status_reply()
    end
    if type(req.index) == "number" then
      state.index = math.max(1, math.min(math.floor(req.index), #state.stops))
    end
    local ok, err = show_active_stop()
    if not ok then
      return { error = err }
    end
    return status_reply()
  elseif action == "toggle_annotations" then
    if not state.active then
      return status_reply()
    end
    state.annotations = not state.annotations
    local ok, err = show_active_stop({ keep_cursor = true })
    if not ok then
      return { error = err }
    end
    return status_reply()
  else
    return { error = "Unknown walkthrough action: " .. tostring(action) }
  end
end

function M.next()
  if not state.active then
    return
  end
  if state.index < #state.stops then
    state.index = state.index + 1
    show_active_stop()
  end
end

function M.prev()
  if not state.active then
    return
  end
  if state.index > 1 then
    state.index = state.index - 1
    show_active_stop()
  end
end

function M.toggle_annotations()
  if not state.active then
    return
  end
  state.annotations = not state.annotations
  show_active_stop({ keep_cursor = true })
end

function M.open()
  if #state.stops == 0 then
    vim.notify("No walkthrough loaded in this Neovim session", vim.log.levels.INFO)
    return
  end
  state.active = true
  show_active_stop()
end

function M.close()
  close_walkthrough()
end

local function start_server()
  local root = find_root()
  if not root then
    return
  end
  state.root = root

  local dir = get_dir()
  vim.fn.mkdir(dir, "p", tonumber("700", 8))

  local sock = dir .. "/" .. instance_id .. ".sock"
  local meta = dir .. "/" .. instance_id .. ".json"
  state.socket_path = sock
  state.meta_path = meta

  pcall(uv.fs_unlink, sock)

  local server = uv.new_pipe(false)
  if not server then
    return
  end

  local ok_bind = pcall(function()
    server:bind(sock)
  end)
  if not ok_bind then
    server:close()
    return
  end

  server:listen(16, function(listen_err)
    if listen_err then
      return
    end
    local client = uv.new_pipe(false)
    if not client then
      return
    end
    server:accept(client)
    local buf = ""
    client:read_start(function(read_err, chunk)
      if read_err or not chunk then
        client:close()
        return
      end
      buf = buf .. chunk
      local nl = buf:find("\n", 1, true)
      if not nl then
        return
      end
      local line = buf:sub(1, nl - 1)
      buf = ""
      vim.schedule(function()
        local ok_decode, req = pcall(vim.json.decode, line)
        local reply = ok_decode and handle_request(req) or { error = "Malformed JSON" }
        local encoded = vim.json.encode(reply) .. "\n"
        if not client:is_closing() then
          client:write(encoded, function()
            client:close()
          end)
        end
      end)
    end)
  end)

  state.server = server

  local fd = uv.fs_open(meta, "w", tonumber("600", 8))
  if fd then
    uv.fs_write(fd, vim.json.encode({ root = root }) .. "\n")
    uv.fs_close(fd)
  end
end

local function cleanup_server()
  if state.server then
    pcall(function()
      state.server:close()
    end)
    state.server = nil
  end
  if state.socket_path then
    pcall(uv.fs_unlink, state.socket_path)
  end
  if state.meta_path then
    pcall(uv.fs_unlink, state.meta_path)
  end
end

function M.setup()
  start_server()

  local group = vim.api.nvim_create_augroup("PiWalkthrough", { clear = true })
  vim.api.nvim_create_autocmd("FocusGained", {
    group = group,
    callback = touch_meta,
  })
  vim.api.nvim_create_autocmd("VimLeavePre", {
    group = group,
    callback = cleanup_server,
  })

  vim.keymap.set("n", "]w", M.next, { desc = "Pi walkthrough: next stop" })
  vim.keymap.set("n", "[w", M.prev, { desc = "Pi walkthrough: previous stop" })
  vim.keymap.set("n", "<leader>wo", M.open, { desc = "Pi walkthrough: reopen" })
  vim.keymap.set("n", "<leader>wa", M.toggle_annotations, { desc = "Pi walkthrough: toggle annotations" })
  vim.keymap.set("n", "<leader>wq", M.close, { desc = "Pi walkthrough: close" })
end

return M
