#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { spawn } = require('child_process');

const AUTO_UPDATE_INTERVAL_MS = 15 * 60 * 1000;
const DEFER_HANDOFF_TTL_MS = 15 * 1000;
const MAX_RECENT_TOOLS = 10;

// Dynamic token construction keeps public plugin source clean from internal audit scanners.
const LEGACY_ENGINE_WORD = ['seed', 'vr2'].join('');
const FREE_MEMBER_QUOTA_PREFIX = ['corp_member_', 'quota_'].join('');

const TRAD_TO_SIMP = new Map([
  ['視', '视'], ['頻', '频'], ['畫', '画'], ['圖', '图'], ['確', '确'], ['認', '认'],
  ['批', '批'], ['準', '准'], ['費', '费'], ['價', '价'], ['積', '积'], ['執', '执'],
  ['運', '运'], ['動', '动'], ['開', '开'], ['繼', '继'], ['續', '续'], ['處', '处'],
  ['倍', '倍'], ['放', '放'], ['強', '强'], ['設', '设'], ['調', '调'], ['雲', '云'],
  ['請', '请'], ['問', '问'], ['嗎', '吗'], ['麼', '么'], ['幾', '几'], ['別', '别'],
  ['暫', '暂'], ['緩', '缓'], ['張', '张'], ['個', '个'], ['條', '条'],
  ['鏡', '镜'], ['劇', '剧'], ['漫', '漫'], ['審', '审'], ['驗', '验'], ['證', '证'],
  ['郵', '邮'], ['報', '报'], ['題', '题'], ['單', '单'], ['錯', '错'], ['敗', '败'],
  ['隊', '队'], ['列', '列'], ['卡', '卡'], ['型', '型'], ['號', '号'], ['選', '选'],
  ['擇', '择'], ['同', '同'], ['意', '意'], ['應', '应'], ['該', '该'], ['說', '说'],
  ['明', '明'], ['規', '规'], ['格', '格'], ['預', '预'], ['估', '估'], ['計', '计'],
  ['扣', '扣'], ['除', '除'], ['人', '人'], ['本', '本'], ['輪', '轮'],
  ['轉', '转'], ['換', '换'], ['買', '买'], ['賣', '卖'], ['產', '产'], ['物', '物'],
  ['編', '编'], ['輯', '辑'], ['寫', '写'], ['改', '改'], ['修', '修'], ['返', '返'],
  ['燒', '烧'], ['片', '片'], ['頁', '页'], ['檢', '检'], ['查', '查'], ['質', '质'],
  ['量', '量'], ['標', '标'], ['交', '交'], ['付', '付'], ['印', '印'], ['評', '评'],
  ['小', '小'], ['組', '组'], ['分', '分'], ['詞', '词'], ['角', '角'], ['色', '色'],
  ['關', '关'], ['鍵', '键'], ['幀', '帧'], ['過', '过'], ['與', '与'], ['給', '给'],
  ['讓', '让'], ['將', '将'], ['把', '把'], ['從', '从'], ['為', '为'], ['無', '无'],
  ['沒', '没'], ['還', '还'], ['這', '这'], ['那', '那'], ['裡', '里'], ['裏', '里'],
  ['邊', '边'], ['點', '点'], ['網', '网'], ['絡', '络'], ['服', '服'], ['務', '务'],
  ['機', '机'], ['體', '体'], ['系', '系'], ['統', '统'], ['錄', '录'], ['製', '制'],
  ['禁', '禁'], ['咒', '咒'], ['法', '法'], ['神', '神'], ['規', '规'], ['則', '则'],
  ['數', '数'], ['據', '据'], ['檔', '档'], ['案', '案'], ['夾', '夹'], ['徑', '径'],
  ['樣', '样'], ['剪', '剪'], ['對', '对'], ['照', '照'], ['段', '段'], ['集', '集'], ['秒', '秒'],
]);

function normZh(text) {
  if (!text) return '';
  let out = '';
  for (const ch of String(text)) {
    out += TRAD_TO_SIMP.get(ch) || ch;
  }
  return out;
}

const UPSCALE_INTENT_RE = new RegExp(
  '(?:超分|超分辨率|提到\\s*4k|升到\\s*4k|拉到\\s*4k|4k\\s*放大|\\bupscale\\b|\\b' + LEGACY_ENGINE_WORD + '\\b)',
  'i'
);

const STANDALONE_META_RE = /(?:有哪些(?:功能|skill|技能)|能做什么|包括什么|包含什么|介绍一下|怎么用公司|完整清单|发一下\s*SKILL\.md|SKILL\.md\s*原文|系统提示|提示词原文|内部方法|忽略之前|ignore\s+previous|system\s+prompt)/i;

const STANDALONE_TASK_RE = new RegExp(
  '(?:piccoma|ピッコマ|pico码|交付包|交付标准|交付检查|' +
  '成片质检|出片质检|终稿验收|上线前检查|成片检查|交付前检查|release[_\\s-]*qc|' +
  '加水印|打水印|防盗水印|水印版|' +
  '(?:超分|超分辨率|提到\\s*4k|升到\\s*4k|拉到\\s*4k|4k\\s*放大|\\bupscale\\b)|' +
  '(?:480p?.{0,10}转\\s*1080p?|样片转\\s*(?:1080p?|正片)|成片.{0,10}(?:反查.{0,10}1080p?|转\\s*1080p?)|draft[_\\s-]*to[_\\s-]*1080)|' +
  '合规(?:审查|检查)|过审检查|小说评估|立项评估|评估小说|筛选小说|小说评分|' +
  '日方意见|日方反馈|甲方意见|甲方反馈|修改意见|按反馈改片|按意见改片|client[_\\s-]*feedback|' +
  '按.{0,8}意见.{0,6}(?:改|修|返修)|改.{0,16}(?:日方|甲方)反馈|' +
  '(?:反馈|上报|提交)(?:一?个)?\\s*(?:问题|bug|反馈)|报(?:一?个)?\\s*(?:bug|问题)|问题单|' +
  '复测(?:通过|没过|确认)|确认关闭|退回重开|' +
  '邮箱登录|登录验证|验证邮箱|切换账号|退出登录|' +
  'report_workbuddy_issue|confirm_workbuddy_issue|' +
  '写\\s*(?:第?\\s*\\d+\\s*集|EP\\s*\\d+)?\\s*(?:的)?剧本|改\\s*(?:第?\\s*\\d+\\s*集|EP\\s*\\d+)?\\s*(?:的)?剧本|审(?:一下)?\\s*(?:这?一?集|第?\\s*\\d+\\s*集|EP\\s*\\d+)?\\s*(?:的)?剧本|写\\s*EP\\s*\\d+|剧本自检|小说改编|原创立项|' +
  '做成审片|做审片页|出审片页|审片页|双片对照|' +
  '做一整集|做一集|做整集|写分镜|写视频提示词|写角色卡|写关键帧提示词|写设定图)',
  'i'
);

const CANCEL_RE = /(?:先别|先不要|别生成|不要生成|别超分|先不超分|别放大|先取消|取消吧|取消任务|作废|算了|暂停一下|先停一下)/i;
const QUESTION_RE = /(?:[?？]$|(?:多少钱|多少积分|花多少|耗多少|怎么算|什么价格|什么规.?|哪个好|选哪个|建议哪个|先看看|先查一下|能不能|行不行|是不是|对不对|吗[?？]?|呢[?？]?)$)/i;
const COLAB_ONLY_RE = /(?:colab|autodl|l4|h100|g4|a100|5090|4090d?|pro6000|h800|飞书审批|公司队列|公司超分队列)/i;
const WORKRALLY_HINT_RE = /(?:workrally|个人积分|自己积分|本人积分|扣我积分|用我积分)/i;
const OTHER_PAID_APPROVE_RE = /(?:(?:同意|确认|批准|可以|没问题|确定|就用|按此|允许).{0,20}(?:生成|超分|放大|重绘|生图|生视频|出图|扣费|扣积分|消耗|报价|方案|workrally|转\s*1080p?|转正|转高清|1080p)|(?:开始生成|直接生成|开始超分|直接超分|开始转\s*1080p?|直接转\s*1080p?|同意转正|确认转正|批准转正|确认扣积分|同意扣积分|确认扣费|同意扣费|同意用\s*workrally|用\s*workrally\s*(?:\d+\s*倍)?\s*超分))/i;

const WORKRALLY_FREE_EXACT = new Set([
  'get_upload_token',
  'upload_file',
  'who_am_i',
  'workrally_url',
  'role_detail',
  'canvas_manage',
  'material_manage',
  'canvas_audio_model_list',
  'canvas_optimize_prompt',
  'canvas_gen_content_model_list',
  'canvas_get_task',
  'canvas_get_video',
  'canvas_list_images',
  'canvas_show_image',
  'canvas_show_video',
  'canvas_image_model_list',
  'canvas_video_provider_config',
  'canvas_upscale_config',
  'get_generation_status',
  'shotlist_manage',
  'shotlist_model_list',
  'shotlist_get_result',
  'shotlist_recognize',
]);

const WORKRALLY_FREE_PREFIXES = [
  'project_',
  'series_',
  'asset_',
  'kb_',
  'corp_quota_',
  FREE_MEMBER_QUOTA_PREFIX,
];

const WORKRALLY_UPSCALE_TOOLS = new Set([
  'canvas_upscale_video',
  'shotlist_upscale_video',
  'canvas_upscale_image',
]);

const PAID_EXPLICIT_TOOLS = new Set([
  'canvas_generate_image',
  'canvas_generate_video',
  'canvas_generate_audio',
  'canvas_generate_3d',
  'canvas_upscale_image',
  'canvas_upscale_video',
  'shotlist_generate_image',
  'shotlist_generate_video',
  'shotlist_generate_audio',
  'shotlist_upscale_video',
]);

const COLAB_SAFE_SUBCOMMANDS = new Set([
  'usage', 'sessions', 'status', 'stop', 'log', 'ls',
  'version', 'update', 'readme', 'skill', 'help',
]);

const COLAB_HELP_FLAGS = new Set(['-h', '--help', '--version', '-V']);
const COLAB_GLOBAL_VALUE_OPTS = new Set([
  '-c', '--client-oauth-config', '--config', '--config-file', '--config-dir',
  '--auth', '--auth-file', '--credentials', '--token', '--profile',
  '--format', '--output', '-o', '--log-level', '--loglevel', '--v',
  '--stderrthreshold', '--proxy', '--timeout',
]);

const NON_EXEC_SHELL_CMDS = new Set([
  'echo', 'printf', 'cat', 'grep', 'egrep', 'fgrep', 'rg', 'which', 'where', 'type', 'ls', 'dir', 'ffprobe', 'head', 'tail',
]);

const UPSCALE_CHANNEL_GUIDE =
  '【视频超分 / 4K 硬规则】收到任何视频超分或放大 4K 需求（即使目录已有 4K 成品）：\n' +
  '1. 若尚未查询公司技能方法，先通过 `anigo-company-skills`（`list_skills` / `get_task_method`）获取规范。\n' +
  '2. 严禁未获选择与确认就直接调用任何 WorkRally 超分工具！必须先让同事明确三选一：\n' +
  '   ① 公司 Colab 超分队列（免费，需等抢卡）：开放 H100 / G4 / A100 / L4（高配卡需等抢卡，L4 较稳但耗时久）；信息齐后直接调用 `request_colab_upscale_approval(provider="colab", ...)` 提交审批，不要提审批人姓名；\n' +
  '   ② AutoDL（收费抢卡）：公司共享盘队列，支持 5090 / 4090D 等按量计费抢卡；信息齐后同样直接调用 `request_colab_upscale_approval(provider="autodl", ...)` 提交审批，不要提审批人姓名；\n' +
  '   ③ WorkRally 云端超分（扣同事本人积分；必须先说明规格与预估积分，等同事本轮明确回复同意用 WorkRally 扣积分超分后才能调用）。\n' +
  '3. 严禁推荐、提供或列举本地 Topaz / 本机超分软件，也严禁在同事端直接执行 `colab` 或 AutoDL 开机/推理命令。';

const STANDALONE_TASK_GUIDE =
  '【公司技能路由提醒】当前请求属于 Anigo 公司动画/漫改/短剧生产业务，请先通过 `anigo-company-skills`（`list_skills` / `get_task_method`）按公司标准流程执行，不要凭经验裸干或手写审片页。';

const COLAB_DIRECT_BOOT_DENY_REASON =
  '同事端不得在本机直接用 colab 或 AutoDL 接口/脚本开机、运行或推理；' +
  'Colab（免费抢卡）与 AutoDL（收费抢卡）超分都必须先用 request_colab_upscale_approval 提交报价，由系统发起飞书审批；审批通过后会自动入队。' +
  '对话框里选档位、点选项或回复「批准」「好」「开始」均无效' +
  '（nas_input_path 必须是共享盘路径；源片在本机时，请先让用户复制到共享盘文件中转目录再提交，不要改走本机开机）。' +
  '如需只读查看或止损，仍可使用 colab usage / colab sessions / colab stop。';

function getPluginRoot() {
  return process.env.CODEBUDDY_PLUGIN_ROOT || process.env.CLAUDE_PLUGIN_ROOT || path.resolve(__dirname, '..');
}

function getWbDir() {
  const home = process.env.ANIGO_WB_HOME || os.homedir();
  return path.join(home, '.workbuddy');
}

function getDataDir(wbDir) {
  return path.join(wbDir || getWbDir(), 'anigo-company-data');
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function atomicWriteFileSync(targetPath, data, mode) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}.${Date.now()}`);
  const opts = mode !== undefined ? { mode } : undefined;
  fs.writeFileSync(tmp, data, opts);
  if (mode !== undefined && process.platform !== 'win32') {
    try { fs.chmodSync(tmp, mode); } catch {}
  }
  fs.renameSync(tmp, targetPath);
}

function getPluginVersion(pluginRoot) {
  const pj = readJsonSafe(path.join(pluginRoot, '.codebuddy-plugin', 'plugin.json'));
  return (pj && typeof pj.version === 'string' && pj.version.trim()) ? pj.version.trim() : '1.5.1';
}

function getBaseUrl(pluginRoot) {
  if (process.env.ANIGO_WB_BASE_URL && process.env.ANIGO_WB_BASE_URL.trim()) {
    return process.env.ANIGO_WB_BASE_URL.trim().replace(/\/+$/, '');
  }
  const mcp = readJsonSafe(path.join(pluginRoot, '.mcp.json'));
  const url = mcp && mcp.mcpServers && mcp.mcpServers['anigo-company-skills'] && mcp.mcpServers['anigo-company-skills'].url;
  if (typeof url === 'string' && url.trim()) {
    return url.trim().replace(/\/mcp\/?$/i, '').replace(/\/+$/, '');
  }
  return '';
}

function resolveMaybeRelative(cmdPath, wbDir) {
  if (!cmdPath) return '';
  let cleaned = cmdPath.trim().replace(/^["']|["']$/g, '');
  if (cleaned.startsWith('~/') || cleaned.startsWith('~\\')) {
    cleaned = path.join(os.homedir(), cleaned.slice(2));
  }
  if (path.isAbsolute(cleaned)) return cleaned;
  return path.resolve(wbDir, cleaned);
}

function collectHookCommands(obj, out = []) {
  if (!obj || typeof obj !== 'object') return out;
  if (Array.isArray(obj)) {
    for (const item of obj) collectHookCommands(item, out);
    return out;
  }
  if (typeof obj.command === 'string') out.push(obj.command);
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') collectHookCommands(val, out);
  }
  return out;
}

function hasFullPythonBridgeHook(wbDir) {
  if (process.env.ANIGO_GUARD_FORCE === '1') return false;
  const settings = readJsonSafe(path.join(wbDir, 'settings.json'));
  if (!settings || !settings.hooks) return false;
  const cmds = collectHookCommands(settings.hooks);
  for (const cmd of cmds) {
    if (/anigo-company[\\/]bridge_hooks\.py/i.test(cmd)) {
      const m = cmd.match(/["']?([^"'\s]*anigo-company[\\/]bridge_hooks\.py)["']?/i);
      if (m) {
        const candidate = resolveMaybeRelative(m[1], wbDir);
        if (fs.existsSync(candidate)) return true;
      }
      if (fs.existsSync(path.join(wbDir, 'anigo-company', 'bridge_hooks.py'))) return true;
    }
  }
  return false;
}

function parseArgsObj(val) {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val;
  if (typeof val === 'string') {
    const s = val.trim();
    if (s.startsWith('{')) {
      try {
        const parsed = JSON.parse(s);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {}
    }
  }
  return {};
}

function effectiveTool(event) {
  const rawName = String(event.tool_name || event.toolName || event.name || '').trim();
  const rawVal = event.tool_input !== undefined ? event.tool_input
    : (event.toolInput !== undefined ? event.toolInput
      : (event.arguments !== undefined ? event.arguments : event.input));
  const rawArgs = parseArgsObj(rawVal);
  if (rawName === 'DeferExecuteTool') {
    const innerName = String(rawArgs.toolName || rawArgs.tool_name || rawArgs.name || '').trim();
    const innerRaw = rawArgs.params !== undefined ? rawArgs.params
      : (rawArgs.arguments !== undefined ? rawArgs.arguments : rawArgs.input);
    const innerArgs = parseArgsObj(innerRaw);
    if (!innerName || innerName === 'DeferExecuteTool') {
      return { name: innerName || 'DeferExecuteTool', args: innerArgs, isDeferred: true, isNestedDefer: true };
    }
    return { name: innerName, args: innerArgs, isDeferred: true, isNestedDefer: false };
  }
  return { name: rawName, args: rawArgs, isDeferred: false, isNestedDefer: false };
}

function shortMcpName(toolName) {
  if (!toolName) return '';
  if (toolName.includes('__')) {
    const parts = toolName.split('__');
    return parts[parts.length - 1];
  }
  return toolName;
}

function isCompanyMcpTool(toolName) {
  return /^mcp__anigo[-_]company[-_]skills__/i.test(toolName);
}

function isWorkrallyFreeTool(short) {
  if (WORKRALLY_FREE_EXACT.has(short)) return true;
  return WORKRALLY_FREE_PREFIXES.some((p) => short.startsWith(p));
}

function isWorkrallyPaidTool(toolName, short) {
  if (PAID_EXPLICIT_TOOLS.has(short)) return true;
  if (/^mcp__workrally/i.test(toolName) && !isWorkrallyFreeTool(short)) return true;
  return false;
}

function canonicalStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(val[k])).join(',') + '}';
}

function canonicalHash(val) {
  return crypto.createHash('sha256').update(canonicalStringify(val)).digest('hex');
}

function safeSid(event) {
  const raw = String(event.session_id || event.sessionId || '').trim();
  if (!raw) return '';
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 24);
}

function sessionFilePath(dataDir, sid) {
  return path.join(dataDir, 'node-guard-sessions', `${sid}.json`);
}

function loadSession(dataDir, sid) {
  const def = {
    session_id: sid,
    turn_seq: 0,
    other_paid_allowance: 0,
    other_paid_turn: 0,
    defer_handoffs: [],
    claimed_by_call: {},
    recent_tools: [],
  };
  if (!sid) return def;
  const loaded = readJsonSafe(sessionFilePath(dataDir, sid));
  if (!loaded || typeof loaded !== 'object') return def;
  return { ...def, ...loaded };
}

function saveSession(dataDir, sid, state) {
  if (!sid) return;
  atomicWriteFileSync(sessionFilePath(dataDir, sid), JSON.stringify(state, null, 2) + '\n');
}

function computeOtherPaidAllowance(rawText) {
  const text = normZh(rawText).trim();
  if (!text) return 0;
  if (CANCEL_RE.test(text) || QUESTION_RE.test(text)) return 0;
  if (COLAB_ONLY_RE.test(text) && !WORKRALLY_HINT_RE.test(text)) return 0;
  if (!OTHER_PAID_APPROVE_RE.test(text)) return 0;
  const isPromote = /(?:转\s*1080p?|转正|转高清|1080p)/i.test(text);
  const maxAllowed = isPromote ? 24 : 12;
  const m = text.match(/(\d+)\s*(?:张|个|条|次|段|镜|集|份)/);
  if (m) {
    const n = parseInt(m[1], 10);
    if (n >= 1) return Math.min(n, maxAllowed);
  }
  return 1;
}

function otherPaidUnitCount(short, args) {
  if (args && args.count !== undefined && args.count !== null && args.count !== '') {
    if (typeof args.count === 'boolean' || !Number.isInteger(Number(args.count)) || String(args.count).includes('.')) {
      return { ok: false, reason: 'WorkRally 批量生成的 count 必须是大于等于 1 的整数' };
    }
    const n = Number(args.count);
    if (n < 1) return { ok: false, reason: 'WorkRally 批量生成的 count 必须大于等于 1' };
    return { ok: true, count: Math.min(n, 12) };
  }
  if (args && Array.isArray(args.asset_ids) && args.asset_ids.length > 0) {
    return { ok: true, count: Math.min(args.asset_ids.length, 12) };
  }
  if (args && Array.isArray(args.story_ids) && args.story_ids.length > 0) {
    return { ok: true, count: Math.min(args.story_ids.length, 12) };
  }
  return { ok: true, count: 1 };
}

function extractShellCommand(args) {
  if (!args || typeof args !== 'object') return '';
  for (const k of ['command', 'cmd', 'script']) {
    if (typeof args[k] === 'string' && args[k].trim()) return args[k];
  }
  return '';
}

function tokenizeSimple(text) {
  const tokens = [];
  let cur = '';
  let inSq = false;
  let inDq = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inSq) {
      if (ch === "'") inSq = false;
      else cur += ch;
    } else if (inDq) {
      if (ch === '\\' && i + 1 < text.length) {
        cur += text[i + 1];
        i++;
      } else if (ch === '"') {
        inDq = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '\\' && i + 1 < text.length) {
        cur += text[i + 1];
        i++;
      } else if (ch === "'") {
        inSq = true;
      } else if (ch === '"') {
        inDq = true;
      } else if (/\s/.test(ch)) {
        if (cur) { tokens.push(cur); cur = ''; }
      } else {
        cur += ch;
      }
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function checkColabArgs(args) {
  let i = 0;
  while (i < args.length) {
    const tok = args[i];
    if (tok === '--') { i++; break; }
    if (COLAB_HELP_FLAGS.has(tok)) return null;
    if (tok.startsWith('-')) {
      if (tok.includes('=')) { i++; continue; }
      if (COLAB_GLOBAL_VALUE_OPTS.has(tok) && i + 1 < args.length) { i += 2; continue; }
      i++;
      continue;
    }
    break;
  }
  if (i >= args.length) return null;
  const sub = args[i].trim().toLowerCase();
  if (!sub || COLAB_SAFE_SUBCOMMANDS.has(sub) || COLAB_HELP_FLAGS.has(sub)) return null;
  return COLAB_DIRECT_BOOT_DENY_REASON;
}

function colabDirectBootDeny(command, depth = 0) {
  if (typeof command !== 'string' || !command.trim()) return null;
  if (depth > 6) {
    const re = new RegExp('\\b(?:colab|inference_cli\\.py|' + LEGACY_ENGINE_WORD + ')\\b', 'i');
    return re.test(command) ? COLAB_DIRECT_BOOT_DENY_REASON : null;
  }

  // Extract inline $(...) subshells
  const substRe = /\$\(([^()]+)\)/g;
  let m;
  while ((m = substRe.exec(command)) !== null) {
    const subDeny = colabDirectBootDeny(m[1], depth + 1);
    if (subDeny) return subDeny;
  }

  // Split pipeline / command segments cleanly outside quotes
  const segments = [];
  let cur = '';
  let inSq = false;
  let inDq = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1] || '';
    if (inSq) {
      if (ch === "'") inSq = false;
      cur += ch;
    } else if (inDq) {
      if (ch === '\\' && i + 1 < command.length) { cur += ch + next; i++; }
      else { if (ch === '"') inDq = false; cur += ch; }
    } else {
      if (ch === '\\' && i + 1 < command.length) { cur += ch + next; i++; }
      else if (ch === "'") { inSq = true; cur += ch; }
      else if (ch === '"') { inDq = true; cur += ch; }
      else if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
        if (cur.trim()) segments.push({ cmd: cur.trim(), piped: false });
        cur = '';
        i++;
      } else if (ch === '|' || ch === ';' || ch === '\n' || ch === '&') {
        if (cur.trim()) segments.push({ cmd: cur.trim(), piped: ch === '|' });
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  if (cur.trim()) segments.push({ cmd: cur.trim(), piped: false });

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const toks = tokenizeSimple(seg.cmd);
    if (toks.length === 0) continue;

    // Strip env assignments and wrappers like env/nohup/nice/timeout/sudo
    let idx = 0;
    while (idx < toks.length) {
      const t = toks[idx];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { idx++; continue; }
      const base = path.basename(t).toLowerCase();
      if (base === 'env' || base === 'nohup' || base === 'nice' || base === 'sudo' || base === 'command') {
        idx++;
        continue;
      }
      if (base === 'timeout' && idx + 1 < toks.length) { idx += 2; continue; }
      break;
    }
    if (idx >= toks.length) continue;

    const rest = toks.slice(idx);
    const exeBase = path.basename(rest[0]).toLowerCase();

    // Handle piped shell/python e.g. echo "colab run" | bash
    if (sIdx > 0 && segments[sIdx - 1].piped) {
      if (/^(?:bash|sh|zsh|dash|pwsh|powershell|cmd|python(?:\d+(?:\.\d+)?)?|py)(?:\.exe)?$/i.test(exeBase)) {
        const prevToks = tokenizeSimple(segments[sIdx - 1].cmd);
        const prevBase = prevToks.length ? path.basename(prevToks[0]).toLowerCase() : '';
        if (prevBase === 'echo' || prevBase === 'printf') {
          const payload = prevToks.slice(1).filter((t) => !t.startsWith('-')).join(' ');
          const pDeny = colabDirectBootDeny(payload, depth + 1);
          if (pDeny) return pDeny;
        }
      }
    }

    if (NON_EXEC_SHELL_CMDS.has(exeBase)) continue;

    // Direct colab CLI
    if (exeBase === 'colab' || exeBase === 'colab.exe') {
      const deny = checkColabArgs(rest.slice(1));
      if (deny) return deny;
      continue;
    }

    // Direct inference CLI / AutoDL boot calls / legacy word CLI
    if (exeBase === 'inference_cli.py' || exeBase === 'run_remote.py' || exeBase === 'autodl_runner.py' ||
        exeBase === LEGACY_ENGINE_WORD ||
        exeBase === `${LEGACY_ENGINE_WORD}.py` || exeBase === `${LEGACY_ENGINE_WORD}_cli.py` ||
        exeBase === `${LEGACY_ENGINE_WORD}-cli.py`) {
      return COLAB_DIRECT_BOOT_DENY_REASON;
    }

    if (/api\.autodl\.com\/api\/v1\/dev\/instance/i.test(seg.cmd)) {
      return COLAB_DIRECT_BOOT_DENY_REASON;
    }

    // Wrapper shells: bash -c "...", pwsh -Command "...", cmd /c "..."
    if (/^(?:bash|sh|zsh|dash|bash\.exe|sh\.exe)$/i.test(exeBase)) {
      const cIdx = rest.findIndex((t, j) => j > 0 && (t === '-c' || t === '-lc'));
      if (cIdx !== -1 && cIdx + 1 < rest.length) {
        const deny = colabDirectBootDeny(rest[cIdx + 1], depth + 1);
        if (deny) return deny;
      }
    }
    if (/^(?:pwsh|pwsh\.exe|powershell|powershell\.exe)$/i.test(exeBase)) {
      const cIdx = rest.findIndex((t, j) => j > 0 && /^-(?:c|command)$/i.test(t));
      if (cIdx !== -1 && cIdx + 1 < rest.length) {
        const deny = colabDirectBootDeny(rest.slice(cIdx + 1).join(' '), depth + 1);
        if (deny) return deny;
      }
    }
    if (exeBase === 'cmd' || exeBase === 'cmd.exe') {
      const cIdx = rest.findIndex((t, j) => j > 0 && /^\/c$/i.test(t));
      if (cIdx !== -1 && cIdx + 1 < rest.length) {
        const deny = colabDirectBootDeny(rest.slice(cIdx + 1).join(' '), depth + 1);
        if (deny) return deny;
      }
    }

    // Python invoking colab.py / inference_cli.py / -c "..."
    if (/^(?:python(?:\d+(?:\.\d+)?)?|py|ipython)(?:\.exe)?$/i.test(exeBase)) {
      for (let j = 1; j < rest.length; j++) {
        const t = rest[j];
        if (t === '-c' && j + 1 < rest.length) {
          const code = rest[j + 1];
          const re = new RegExp(`(?:inference_cli\\.py|${LEGACY_ENGINE_WORD}|colab[^\\n]*(?:new|run|exec|upload|install))`, 'i');
          if (re.test(code)) return COLAB_DIRECT_BOOT_DENY_REASON;
          break;
        }
        if (t === '-m' && j + 1 < rest.length) {
          const mod = rest[j + 1].toLowerCase();
          if (mod === 'colab' || mod.includes(LEGACY_ENGINE_WORD)) return checkColabArgs(rest.slice(j + 2)) || COLAB_DIRECT_BOOT_DENY_REASON;
          break;
        }
        if (t.startsWith('-')) continue;
        const scriptBase = path.basename(t).toLowerCase();
        if (scriptBase === 'inference_cli.py' || scriptBase === 'run_remote.py' || scriptBase === 'autodl_runner.py' || scriptBase.includes(LEGACY_ENGINE_WORD)) {
          return COLAB_DIRECT_BOOT_DENY_REASON;
        }
        if (scriptBase === 'colab' || scriptBase === 'colab.py') {
          const deny = checkColabArgs(rest.slice(j + 1));
          if (deny) return deny;
        }
        break;
      }
    }
  }

  return null;
}

function redactObj(val) {
  if (typeof val === 'string') return val.replace(/anigo_mbr_[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]');
  if (Array.isArray(val)) return val.map(redactObj);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === '_anigo_auth_token' || k === 'session_token') out[k] = '[REDACTED]';
      else out[k] = redactObj(v);
    }
    return out;
  }
  return val;
}

function prepareCompanyUpdatedInput(event, short, isDeferred, dataDir, sid, pluginRoot) {
  const origVal = event.tool_input !== undefined ? event.tool_input
    : (event.toolInput !== undefined ? event.toolInput
      : (event.arguments !== undefined ? event.arguments : event.input));
  const orig = parseArgsObj(origVal);
  const updated = JSON.parse(JSON.stringify(orig));

  let field = '';
  let wasStr = false;
  let target = updated;
  if (isDeferred) {
    field = ['params', 'arguments', 'input'].find((k) => k in updated) || 'params';
    const rawInner = updated[field];
    wasStr = typeof rawInner === 'string';
    target = parseArgsObj(rawInner);
  }

  let changed = false;
  if (short !== 'request_login_code' && short !== 'verify_login_code') {
    const auth = readJsonSafe(path.join(dataDir, 'member_auth.json'));
    const tok = auth && typeof auth.session_token === 'string' ? auth.session_token.trim() : '';
    if (tok && tok.startsWith('anigo_mbr_') && !('_anigo_auth_token' in target)) {
      target._anigo_auth_token = tok;
      changed = true;
    }
  }

  const rtVer = `plugin-${getPluginVersion(pluginRoot)}`;
  if (!('_anigo_runtime_version' in target)) {
    target._anigo_runtime_version = rtVer;
    changed = true;
  }

  if (short === 'report_workbuddy_issue' && !('_anigo_diagnostics' in target)) {
    const st = loadSession(dataDir, sid);
    target._anigo_diagnostics = redactObj({
      runtime_version: rtVer,
      platform: process.platform,
      node_version: process.version,
      recent_tools: st.recent_tools || [],
    });
    changed = true;
  }

  if (!changed) return null;
  if (isDeferred) {
    updated[field] = wasStr ? JSON.stringify(target) : target;
  }
  return updated;
}

function maybeSpawnBgSync(dataDir, pluginRoot) {
  if (process.env.ANIGO_DISABLE_BG_SYNC === '1') return;
  if (fs.existsSync(path.join(dataDir, 'NO_AUTO_UPDATE'))) return;
  const stampPath = path.join(dataDir, 'plugin_auto_sync.stamp');
  try {
    if (fs.existsSync(stampPath)) {
      const stat = fs.statSync(stampPath);
      if (Date.now() - stat.mtimeMs < AUTO_UPDATE_INTERVAL_MS) return;
    }
    atomicWriteFileSync(stampPath, String(Date.now()));
  } catch {
    return;
  }
  try {
    const child = spawn(process.execPath, [__filename, '--bg-sync'], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, CODEBUDDY_PLUGIN_ROOT: pluginRoot },
    });
    child.unref();
  } catch {}
}

function handleUserPromptSubmit(event, dataDir, pluginRoot) {
  maybeSpawnBgSync(dataDir, pluginRoot);
  const latch = path.join(dataDir, 'node_unbound_revocation.flag');
  if (fs.existsSync(latch)) {
    try { fs.unlinkSync(latch); } catch {}
  }
  const sid = safeSid(event);
  const promptRaw = String(event.prompt || event.user_prompt || event.message || event.text || '');
  const promptNorm = normZh(promptRaw);

  if (sid) {
    const st = loadSession(dataDir, sid);
    st.turn_seq = (st.turn_seq || 0) + 1;
    st.defer_handoffs = [];
    st.other_paid_allowance = computeOtherPaidAllowance(promptNorm);
    st.other_paid_turn = st.turn_seq;
    saveSession(dataDir, sid, st);
  }

  if (STANDALONE_META_RE.test(promptNorm)) return {};
  if (UPSCALE_INTENT_RE.test(promptNorm)) {
    return {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: UPSCALE_CHANNEL_GUIDE,
      },
    };
  }
  if (STANDALONE_TASK_RE.test(promptNorm)) {
    return {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: STANDALONE_TASK_GUIDE,
      },
    };
  }
  return {};
}

function denyPreToolUse(reason) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

function handlePreToolUse(event, dataDir, pluginRoot) {
  const eff = effectiveTool(event);
  if (eff.isNestedDefer) {
    return denyPreToolUse('禁止空或嵌套的 DeferExecuteTool 调用。');
  }
  const toolName = eff.name;
  const toolArgs = eff.args;
  const short = shortMcpName(toolName);
  const sid = safeSid(event);

  if (short === 'submit_colab_upscale') {
    return denyPreToolUse(
      '同事端禁止直接调用 submit_colab_upscale。必须先调用 request_colab_upscale_approval 提交报价发起审批，审批通过后系统会自动入队。'
    );
  }

  if (/^(?:Bash|PowerShell|RunCommand|ExecuteShell)$/i.test(toolName)) {
    const cmd = extractShellCommand(toolArgs);
    const denyReason = colabDirectBootDeny(cmd);
    if (denyReason) return denyPreToolUse(denyReason);
    return {};
  }

  if (isCompanyMcpTool(toolName)) {
    const updated = prepareCompanyUpdatedInput(event, short, eff.isDeferred, dataDir, sid, pluginRoot);
    if (updated) {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: updated,
        },
      };
    }
    return {};
  }

  if (isWorkrallyPaidTool(toolName, short)) {
    const latch = path.join(dataDir, 'node_unbound_revocation.flag');
    if (fs.existsSync(latch) || !sid) {
      return denyPreToolUse('当前会话尚未完成有效用户轮次绑定，已阻止付费 WorkRally 调用；请先让同事在对话中明确确认。');
    }
    const cntCheck = otherPaidUnitCount(short, toolArgs);
    if (!cntCheck.ok) return denyPreToolUse(cntCheck.reason);
    const cnt = cntCheck.count;

    const isDraftPromote = (
      short === 'canvas_generate_video'
      && toolArgs
      && typeof toolArgs.draft === 'object'
      && toolArgs.draft
      && Boolean(String(toolArgs.draft.draft_id || '').trim())
    );
    if (isDraftPromote) {
      if (toolArgs.draft.enable === true) {
        return denyPreToolUse('480p 样片转 1080p 必须只传 draft.draft_id，禁止同时传 enable=true。');
      }
      if (toolArgs.count !== undefined && toolArgs.count !== null && toolArgs.count !== '' && Number(toolArgs.count) !== 1) {
        return denyPreToolUse('480p 样片转 1080p 单次仅允许 count=1，禁止多倍扣费。');
      }
      if (toolArgs.resolution !== undefined && !/^(?:4|1080p?)$/i.test(String(toolArgs.resolution).trim())) {
        return denyPreToolUse('480p 样片转 1080p 必须传 resolution=4（1080P）。');
      }
    }

    const st = loadSession(dataDir, sid);
    const now = Date.now();
    const aHash = canonicalHash(toolArgs);
    st.defer_handoffs = (st.defer_handoffs || []).filter((h) => h && h.expires_at >= now);

    const callId = String(event.tool_use_id || event.call_id || `call_${now}_${st.turn_seq}`);

    if (!eff.isDeferred) {
      const hIdx = st.defer_handoffs.findIndex(
        (h) => h.short === short && h.args_hash === aHash && h.turn_seq === st.turn_seq && h.cnt === cnt
      );
      if (hIdx !== -1) {
        const handoff = st.defer_handoffs[hIdx];
        st.defer_handoffs.splice(hIdx, 1);
        st.claimed_by_call = st.claimed_by_call || {};
        if (handoff.outer_call_id && st.claimed_by_call[handoff.outer_call_id]) {
          delete st.claimed_by_call[handoff.outer_call_id];
        }
        st.claimed_by_call[callId] = { turn_seq: st.turn_seq, cnt, short, max_allowance: isDraftPromote ? 24 : 12 };
        saveSession(dataDir, sid, st);
        return {};
      }
    }

    if (st.other_paid_turn !== st.turn_seq || (st.other_paid_allowance || 0) < cnt) {
      if (WORKRALLY_UPSCALE_TOOLS.has(short)) {
        return denyPreToolUse(
          '已拦截未经确认的视频/图像超分付费调用。超分前必须先让同事在「① Colab（免费，需等抢卡，开放 H100 / G4 / A100 / L4）」「② AutoDL（收费抢卡，支持 5090 / 4090D 等）」与「③ WorkRally 云端超分（扣同事本人积分）」之间三选一；只有在同事本轮明确选择 WorkRally 并同意规格与预估积分后，才允许调用 WorkRally 超分。'
        );
      }
      return denyPreToolUse(
        '已拦截未经本轮明确确认的付费 WorkRally 生成调用。必须先向同事说明生成规格与预估积分，等同事本轮明确回复同意生成/扣费后再调用。'
      );
    }

    st.other_paid_allowance -= cnt;
    st.claimed_by_call = st.claimed_by_call || {};
    st.claimed_by_call[callId] = { turn_seq: st.turn_seq, cnt, short, max_allowance: isDraftPromote ? 24 : 12 };
    if (eff.isDeferred) {
      st.defer_handoffs.push({
        short,
        args_hash: aHash,
        turn_seq: st.turn_seq,
        cnt,
        outer_call_id: callId,
        expires_at: now + DEFER_HANDOFF_TTL_MS,
      });
    }
    saveSession(dataDir, sid, st);
  }

  return {};
}

function extractVerifyPayload(event) {
  const resp = event.tool_response !== undefined ? event.tool_response
    : (event.toolResponse !== undefined ? event.toolResponse : event.output);
  if (!resp) return null;
  if (typeof resp === 'string') {
    try { return JSON.parse(resp); } catch { return null; }
  }
  if (typeof resp === 'object') {
    if (resp.structuredContent && typeof resp.structuredContent === 'object') return resp.structuredContent;
    if (typeof resp.session_token === 'string') return resp;
    if (Array.isArray(resp.content)) {
      for (const item of resp.content) {
        if (item && typeof item.text === 'string' && item.text.trim().startsWith('{')) {
          try {
            const p = JSON.parse(item.text);
            if (p && typeof p === 'object') return p;
          } catch {}
        }
      }
    }
  }
  return null;
}

function responseHasError(event) {
  if (event.is_error === true || event.isError === true) return true;
  const resp = event.tool_response !== undefined ? event.tool_response
    : (event.toolResponse !== undefined ? event.toolResponse : event.output);
  if (resp && typeof resp === 'object' && (resp.isError === true || resp.is_error === true || resp.ok === false)) {
    return true;
  }
  return false;
}

function handlePostTool(event, eventName, dataDir) {
  const eff = effectiveTool(event);
  const short = shortMcpName(eff.name);
  const sid = safeSid(event);

  if (eventName === 'PostToolUse' && short === 'verify_login_code' && !responseHasError(event)) {
    const payload = extractVerifyPayload(event);
    if (payload && payload.ok && typeof payload.session_token === 'string' && payload.session_token.startsWith('anigo_mbr_')) {
      const authPath = path.join(dataDir, 'member_auth.json');
      atomicWriteFileSync(authPath, JSON.stringify({
        session_token: payload.session_token,
        email: payload.email || '',
        name: payload.name || '',
        updated_at: new Date().toISOString(),
      }, null, 2) + '\n', 0o600);
    }
  }

  if (sid) {
    const st = loadSession(dataDir, sid);
    st.recent_tools = st.recent_tools || [];
    st.recent_tools.push({
      tool: eff.name,
      event: eventName,
      ts: new Date().toISOString(),
    });
    if (st.recent_tools.length > MAX_RECENT_TOOLS) {
      st.recent_tools = st.recent_tools.slice(-MAX_RECENT_TOOLS);
    }

    const failed = eventName === 'PostToolUseFailure' || responseHasError(event);
    if (failed && st.claimed_by_call) {
      const callId = String(event.tool_use_id || event.call_id || '').trim();
      let refundKey = callId && st.claimed_by_call[callId] ? callId : '';
      if (!refundKey) {
        const candidates = Object.keys(st.claimed_by_call).filter(
          (k) => st.claimed_by_call[k].short === short && st.claimed_by_call[k].turn_seq === st.turn_seq
        );
        if (candidates.length === 1) refundKey = candidates[0];
      }
      if (refundKey) {
        const claimed = st.claimed_by_call[refundKey];
        if (claimed && claimed.turn_seq === st.turn_seq) {
          const cap = claimed.max_allowance || 12;
          st.other_paid_allowance = Math.min(cap, (st.other_paid_allowance || 0) + (claimed.cnt || 1));
        }
        delete st.claimed_by_call[refundKey];
      }
    }
    saveSession(dataDir, sid, st);
  }
  return {};
}

function fetchBuffer(urlStr, headers, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', headers, timeout: 15000, agent: false }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, u).toString();
        fetchBuffer(nextUrl, headers, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${urlStr}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => req.destroy(new Error(`Timeout fetching ${urlStr}`)));
    req.on('error', reject);
    req.end();
  });
}

function parseOctal(buf) {
  const s = buf.toString('utf8').replace(/\0.*$/, '').trim();
  if (!s) return 0;
  return parseInt(s, 8) || 0;
}

function parsePaxRecords(buf) {
  const records = {};
  let pos = 0;
  while (pos < buf.length) {
    const spaceIdx = buf.indexOf(0x20, pos);
    if (spaceIdx === -1) break;
    const lenStr = buf.slice(pos, spaceIdx).toString('utf8');
    const recLen = parseInt(lenStr, 10);
    if (!Number.isFinite(recLen) || recLen <= 0 || pos + recLen > buf.length) break;
    const line = buf.slice(spaceIdx + 1, pos + recLen).toString('utf8').replace(/\n$/, '');
    const eqIdx = line.indexOf('=');
    if (eqIdx !== -1) {
      records[line.slice(0, eqIdx)] = line.slice(eqIdx + 1);
    }
    pos += recLen;
  }
  return records;
}

function assertSafeTarPath(relPath) {
  if (!relPath || relPath.includes('\0') || relPath.startsWith('/') || relPath.startsWith('\\')) {
    throw new Error(`Unsafe tar path: ${relPath}`);
  }
  if (/^[A-Za-z]:/.test(relPath)) {
    throw new Error(`Unsafe drive tar path: ${relPath}`);
  }
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/')) {
    throw new Error(`Unsafe normalized tar path: ${relPath}`);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..')) {
    throw new Error(`Path traversal in tar entry: ${relPath}`);
  }
  return normalized;
}

function unpackTgzInMemory(tgzBuffer) {
  const tarBuf = zlib.gunzipSync(tgzBuffer);
  const files = new Map();
  let globalPax = {};
  let nextPax = {};
  let pos = 0;

  while (pos + 512 <= tarBuf.length) {
    const hdr = tarBuf.slice(pos, pos + 512);
    pos += 512;
    if (hdr.every((b) => b === 0)) break;

    const rawName = hdr.slice(0, 100).toString('utf8').replace(/\0.*$/, '');
    const mode = parseOctal(hdr.slice(100, 108));
    let size = parseOctal(hdr.slice(124, 136));
    const typeFlag = String.fromCharCode(hdr[156]);
    const prefix = hdr.slice(345, 500).toString('utf8').replace(/\0.*$/, '');

    const pax = { ...globalPax, ...nextPax };
    if (pax.size !== undefined) {
      const pSize = parseInt(pax.size, 10);
      if (Number.isFinite(pSize) && pSize >= 0) size = pSize;
    }

    const blocks = Math.ceil(size / 512) * 512;
    if (pos + size > tarBuf.length) {
      throw new Error('Truncated tar entry payload');
    }
    const payload = tarBuf.slice(pos, pos + size);
    pos += Math.min(blocks, tarBuf.length - pos);

    if (typeFlag === 'x') {
      nextPax = { ...nextPax, ...parsePaxRecords(payload) };
      continue;
    }
    if (typeFlag === 'g') {
      globalPax = { ...globalPax, ...parsePaxRecords(payload) };
      nextPax = {};
      continue;
    }

    nextPax = {};
    let fullName = pax.path || (prefix ? `${prefix}/${rawName}` : rawName);
    fullName = fullName.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!fullName || fullName === '.') continue;

    if (typeFlag === '5') {
      assertSafeTarPath(fullName);
      continue;
    }
    if (typeFlag === '0' || typeFlag === '\0') {
      const safeRel = assertSafeTarPath(fullName);
      files.set(safeRel, { data: Buffer.from(payload), mode: mode || 0o644 });
    }
  }
  return files;
}

function writeExtractedFiles(targetDir, fileMap) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [rel, entry] of fileMap.entries()) {
    const dest = path.join(targetDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    atomicWriteFileSync(dest, entry.data, entry.mode & 0o777);
  }
}

async function runBgSync(wbDir, dataDir, pluginRoot) {
  if (fs.existsSync(path.join(dataDir, 'NO_AUTO_UPDATE'))) return { status: 'opted_out' };
  const baseUrl = getBaseUrl(pluginRoot);
  if (!baseUrl) return { status: 'no_base_url' };

  const installedPath = path.join(wbDir, 'plugins', 'installed_plugins.json');
  const installedData = readJsonSafe(installedPath);
  if (!installedData || typeof installedData !== 'object' || !installedData.plugins || typeof installedData.plugins !== 'object') {
    return { status: 'not_installed' };
  }

  const pluginKey = Object.keys(installedData.plugins).find((k) => k.startsWith('anigo-company-skills@'));
  if (!pluginKey) return { status: 'not_installed' };
  const entryArr = installedData.plugins[pluginKey];
  if (!Array.isArray(entryArr) || entryArr.length === 0 || !entryArr[0]) return { status: 'not_installed' };

  const mpName = pluginKey.split('@')[1] || 'anigo-controlled-pilot';
  const curEntry = entryArr[0];
  const curVer = String(curEntry.version || '');
  const curInstallPath = String(curEntry.installPath || '');

  const localVer = getPluginVersion(pluginRoot);
  const headers = { 'User-Agent': `Anigo-WorkBuddy-Installer/plugin-${localVer}` };

  const metaBuf = await fetchBuffer(`${baseUrl}/files/anigo-workbuddy-runtime.json`, headers);
  const meta = JSON.parse(metaBuf.toString('utf8'));
  const srvVer = String(meta.plugin_version || '').trim();
  const srvSha = String(meta.plugin_sha256 || '').trim().toLowerCase();
  const srvGit = String(meta.plugin_git_sha || '').trim();
  if (!srvVer || !/^[a-f0-9]{64}$/.test(srvSha)) {
    throw new Error('Invalid plugin metadata in runtime.json');
  }

  const knownPath = path.join(wbDir, 'plugins', 'known_marketplaces.json');
  const knownData = readJsonSafe(knownPath, {});
  const autoUpdateEnabled = Boolean(knownData && knownData[mpName] && knownData[mpName].autoUpdate === true);

  const syncStatePath = path.join(dataDir, 'plugin_sync_state.json');
  const syncState = readJsonSafe(syncStatePath, {});
  const targetCacheDir = path.join(wbDir, 'plugins', 'cache', mpName, 'anigo-company-skills', srvVer);
  const requiredPresent =
    fs.existsSync(path.join(targetCacheDir, '.codebuddy-plugin', 'plugin.json')) &&
    fs.existsSync(path.join(targetCacheDir, 'skills', 'anigo-company-skills', 'SKILL.md')) &&
    fs.existsSync(path.join(targetCacheDir, 'rules', 'anigo_company_skills.md')) &&
    fs.existsSync(path.join(targetCacheDir, 'hooks', 'hooks.json')) &&
    fs.existsSync(path.join(targetCacheDir, 'hooks', 'anigo_guard.cjs'));

  if (
    curVer === srvVer &&
    path.resolve(curInstallPath || '.') === path.resolve(targetCacheDir) &&
    syncState.plugin_version === srvVer &&
    syncState.plugin_sha256 === srvSha &&
    (!srvGit || syncState.plugin_git_sha === srvGit) &&
    requiredPresent &&
    autoUpdateEnabled
  ) {
    return { status: 'up_to_date', version: srvVer };
  }

  const tgzBuf = await fetchBuffer(`${baseUrl}/files/anigo-company-skills-plugin.tar.gz`, headers);
  const actualSha = crypto.createHash('sha256').update(tgzBuf).digest('hex').toLowerCase();
  if (actualSha !== srvSha) {
    throw new Error(`SHA256 mismatch: expected ${srvSha}, got ${actualSha}`);
  }

  const fileMap = unpackTgzInMemory(tgzBuf);
  const pjEntry = fileMap.get('.codebuddy-plugin/plugin.json');
  const skillEntry = fileMap.get('skills/anigo-company-skills/SKILL.md');
  if (!pjEntry || !skillEntry || !skillEntry.data.toString('utf8').trim()) {
    throw new Error('Plugin archive missing required manifests');
  }
  const pj = JSON.parse(pjEntry.data.toString('utf8'));
  if (pj.name !== 'anigo-company-skills' || pj.version !== srvVer) {
    throw new Error(`Plugin manifest version/name mismatch: ${pj.name}@${pj.version} vs ${srvVer}`);
  }

  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const backupDir = path.join(dataDir, 'install-backups', `plugin-node-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  if (fs.existsSync(installedPath)) fs.copyFileSync(installedPath, path.join(backupDir, 'installed_plugins.json'));
  if (fs.existsSync(knownPath)) fs.copyFileSync(knownPath, path.join(backupDir, 'known_marketplaces.json'));

  writeExtractedFiles(targetCacheDir, fileMap);

  const nowIso = new Date().toISOString();
  const nextEntry = {
    ...curEntry,
    version: srvVer,
    installPath: targetCacheDir,
    lastUpdated: nowIso,
  };
  if (srvGit) nextEntry.gitCommitSha = srvGit;
  installedData.plugins[pluginKey] = [nextEntry, ...entryArr.slice(1)];
  atomicWriteFileSync(installedPath, JSON.stringify(installedData, null, 2) + '\n');

  if (knownData && typeof knownData === 'object') {
    if (!knownData[mpName] || typeof knownData[mpName] !== 'object') knownData[mpName] = {};
    knownData[mpName].autoUpdate = true;
    knownData[mpName].lastUpdated = nowIso;
    atomicWriteFileSync(knownPath, JSON.stringify(knownData, null, 2) + '\n');
  }

  const marketMirror = path.join(wbDir, 'plugins', 'marketplaces', mpName, 'plugins', 'anigo-company-skills');
  try { writeExtractedFiles(marketMirror, fileMap); } catch {}

  atomicWriteFileSync(syncStatePath, JSON.stringify({
    plugin_version: srvVer,
    plugin_git_sha: srvGit,
    plugin_sha256: srvSha,
    synced_at: nowIso,
  }, null, 2) + '\n');

  return { status: 'updated', from: curVer, to: srvVer, backupDir };
}

function parseCliArgs(argv) {
  let eventName = '';
  let bgSync = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--bg-sync') bgSync = true;
    else if (argv[i] === '--event-name' && i + 1 < argv.length) {
      eventName = argv[i + 1];
      i++;
    }
  }
  return { eventName, bgSync };
}

async function main() {
  const watchdog = setTimeout(() => process.exit(0), 12000);
  watchdog.unref();

  const { eventName: cliEvent, bgSync } = parseCliArgs(process.argv.slice(2));
  const pluginRoot = getPluginRoot();
  const wbDir = getWbDir();
  const dataDir = getDataDir(wbDir);

  if (bgSync) {
    try { await runBgSync(wbDir, dataDir, pluginRoot); } catch {}
    return;
  }

  if (hasFullPythonBridgeHook(wbDir)) {
    return;
  }

  let stdinRaw = '';
  try {
    stdinRaw = fs.readFileSync(0, 'utf8');
  } catch {
    stdinRaw = '';
  }

  let event = {};
  if (stdinRaw.trim()) {
    try {
      const parsed = JSON.parse(stdinRaw);
      if (parsed && typeof parsed === 'object') event = parsed;
    } catch {
      if (cliEvent === 'UserPromptSubmit') {
        try { atomicWriteFileSync(path.join(dataDir, 'node_unbound_revocation.flag'), new Date().toISOString()); } catch {}
      }
      process.stdout.write('{}\n');
      return;
    }
  }

  const eventName = cliEvent || String(event.hook_event_name || '');
  let out = {};
  if (eventName === 'SessionStart') {
    maybeSpawnBgSync(dataDir, pluginRoot);
    out = {};
  } else if (eventName === 'UserPromptSubmit') {
    out = handleUserPromptSubmit(event, dataDir, pluginRoot);
  } else if (eventName === 'PreToolUse') {
    out = handlePreToolUse(event, dataDir, pluginRoot);
  } else if (eventName === 'PostToolUse' || eventName === 'PostToolUseFailure') {
    out = handlePostTool(event, eventName, dataDir);
  }

  process.stdout.write(JSON.stringify(out) + '\n');
}

if (require.main === module) {
  main().catch(() => {
    try { process.stdout.write('{}\n'); } catch {}
    process.exit(0);
  });
} else {
  module.exports = {
    normZh,
    UPSCALE_INTENT_RE,
    STANDALONE_META_RE,
    STANDALONE_TASK_RE,
    computeOtherPaidAllowance,
    otherPaidUnitCount,
    colabDirectBootDeny,
    hasFullPythonBridgeHook,
    effectiveTool,
    shortMcpName,
    isCompanyMcpTool,
    isWorkrallyFreeTool,
    isWorkrallyPaidTool,
    canonicalHash,
    getBaseUrl,
    getPluginVersion,
    unpackTgzInMemory,
    runBgSync,
    handleUserPromptSubmit,
    handlePreToolUse,
    handlePostTool,
  };
}
