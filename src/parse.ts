/**
 * 文件路由解析核心（纯函数，无 Vite / Hono 依赖）
 *
 * 把路由文件名解析为 (method, pathSegments)，再把路径段翻译成 Hono 路径。
 * 语法对齐 unrouting / Next.js / Nitro 的 [id] 家族：
 *   [id]        动态参数  → /:id
 *   [[id]]      可选参数  → /:id?
 *   [...id]     catchall → /*
 *   [id]+       重复参数  → Hono 不支持，发射层报错
 *   (group)     路由组    → 不进入路径
 *   index 段              → 删除（index.GET.ts → /）
 *
 * 解析器能解析段内混合参数（users-[id]），但 Hono 无法表达，由发射层报错。
 */

export type SegmentTokenType =
  | "static"
  | "dynamic"
  | "optional"
  | "catchall"
  | "repeatable"
  | "optional-repeatable"
  | "group"

export interface SegmentToken {
  type: SegmentTokenType
  value: string
}

/**
 * 在段内匹配参数/分组 token。顺序即优先级：
 * `[[name]]+`（可选重复）先于 `[[name]]`（可选），避免 `+` 被吞进名字。
 * 未匹配到的文本（含 `[ ] ( )` 残留）会被当作 static，再由 BARE_BRACKET_RE 兜底校验。
 */
const TOKEN_RE = /\[\[([\w-]+)\]\]\+|\[\[([\w-]+)\]\]|\[\.\.\.([\w-]+)\]|\[([\w-]+)\]\+|\[([\w-]+)\]|\(([\w-]+)\)/g
const BARE_BRACKET_RE = /[\[\]()]/

function parseError(file: string, segment: string, detail: string): Error {
  return new Error(`[hono-file-route]${file ? ` ${file}` : ""} 路径段 "${segment}"：${detail}`)
}

/** 把一个路径段解析为 token 序列（支持静态文本与参数/分组交替）。 */
export function parsePathSegment(segment: string, file = ""): SegmentToken[] {
  if (segment === "") return [{ type: "static", value: "" }]

  const tokens: SegmentToken[] = []
  let lastIndex = 0
  TOKEN_RE.lastIndex = 0

  for (let m: RegExpExecArray | null; (m = TOKEN_RE.exec(segment)) !== null; ) {
    if (m.index > lastIndex) {
      tokens.push({ type: "static", value: segment.slice(lastIndex, m.index) })
    }
    let type: SegmentTokenType
    let name: string
    if (m[1] !== undefined) {
      type = "optional-repeatable"
      name = m[1]
    } else if (m[2] !== undefined) {
      type = "optional"
      name = m[2]
    } else if (m[3] !== undefined) {
      type = "catchall"
      name = m[3]
    } else if (m[4] !== undefined) {
      type = "repeatable"
      name = m[4]
    } else if (m[5] !== undefined) {
      type = "dynamic"
      name = m[5]
    } else {
      type = "group"
      name = m[6]
    }
    tokens.push({ type, value: name })
    lastIndex = m.index + m[0].length
  }
  if (lastIndex < segment.length) {
    tokens.push({ type: "static", value: segment.slice(lastIndex) })
  }

  // 残留的括号字符说明存在未闭合/不配对的参数或分组
  for (const t of tokens) {
    if (t.type === "static" && BARE_BRACKET_RE.test(t.value)) {
      throw parseError(file, segment, "存在未闭合或不配对的 [ ] ( )")
    }
  }
  return tokens
}

/**
 * 把路径段发射为 Hono 路径段。
 * 返回 "" 表示该段不参与路径（index 特判 / 纯路由组）。
 */
export function segmentToHonoPath(segment: string, file = ""): string {
  // index 特判：index.GET.ts → /
  if (segment === "index") return ""

  const tokens = parsePathSegment(segment, file)
  const params = tokens.filter((t) => t.type !== "group")
  if (params.length === 0) return "" // 纯路由组
  if (params.length > 1) {
    throw parseError(file, segment, "段内混合参数（如 users-[id]）Hono 无法表达，参数必须独占一段")
  }

  const t = params[0]
  switch (t.type) {
    case "static":
      return t.value
    case "dynamic":
      return `:${t.value}`
    case "optional":
      return `:${t.value}?`
    case "catchall":
      return "*" // Hono 通配符；通配内容无法从 param 取，需自行解析 c.req.raw.url
    case "repeatable":
    case "optional-repeatable":
      throw parseError(file, segment, `重复参数（[x]+ / [[x]]+）Hono 不支持`)
  }
}

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"])
const EXT_RE = /\.ts$/

export interface ParsedRouteFile {
  file: string
  method: string
  segments: string[]
}

/** 保护 [...name] 中的点，避免被 dot 路径分隔逻辑拆开 */
const CATCHALL_SEGMENT_RE = /\[\.\.\.[\w-]+\]/

/** 把文件名拆成「方法 + 路径段」，点与斜杠均为分隔符，但 [...name] 中的点不算 */
function splitRouteName(name: string): string[] {
  const protectedSegs: string[] = []
  const guarded = name.replace(CATCHALL_SEGMENT_RE, (m) => {
    protectedSegs.push(m)
    return `\u0000${protectedSegs.length - 1}\u0000`
  })
  const parts = guarded.replace(/\//g, ".").split(".")
  return parts.map((p) => p.replace(/\u0000(\d+)\u0000/g, (_, n) => protectedSegs[Number(n)] ?? `\u0000${n}\u0000`))
}

/** 解析文件名：点与斜杠等价，末段为 HTTP 方法，其余为路径段（原样保留）。 */
export function parseRouteFileName(fileName: string): ParsedRouteFile {
  const name = fileName.replace(EXT_RE, "")
  if (name === fileName) {
    throw new Error(`[hono-file-route] ${fileName} 不是 .ts 文件`)
  }
  const parts = splitRouteName(name)
  const method = parts.pop()!.toUpperCase()
  if (!HTTP_METHODS.has(method)) {
    throw new Error(`[hono-file-route] ${fileName} 文件末段 "${method}" 不是合法的 HTTP 方法（支持 GET/POST/PUT/DELETE/PATCH/OPTIONS/HEAD）`)
  }
  if (parts.includes("")) {
    throw new Error(`[hono-file-route] ${fileName} 包含空路径段（连续的点或斜杠）`)
  }
  return { file: fileName, method, segments: parts }
}

export interface RouteEntry {
  method: string
  path: string
  file: string
}

/** 逐段打分：静态 > 动态 > 可选 > 通配 */
function scoreSegments(p: string): number[] {
  return p
    .split("/")
    .filter(Boolean)
    .map((part) => {
      if (part.includes("*")) return 50
      if (part.includes(":")) return part.includes("?") ? 100 : 300
      return 400
    })
}

/**
 * 按段比较两条路径的匹配优先级：静态段优先（逐位比较，缺位视为 -Infinity），
 * 分数相同则按字典序兜底，保证排序结果确定、不依赖文件遍历顺序。
 * 参考 unrouting 的 computeScoreSegments / compareRoutes 设计。
 */
export function compareRoutes(a: string, b: string): number {
  const sa = scoreSegments(a)
  const sb = scoreSegments(b)
  const len = Math.max(sa.length, sb.length)
  for (let i = 0; i < len; i++) {
    const va = sa[i] ?? -Infinity
    const vb = sb[i] ?? -Infinity
    if (va !== vb) return vb - va
  }
  return a.localeCompare(b)
}

/**
 * 解析全部路由文件 → 校验（重复检测、非法路径）→ 排序 → 输出 { method, path, file }。
 * 抛出的错误都带文件名，便于定位。
 */
export function buildRouteEntries(files: string[]): RouteEntry[] {
  const entries: RouteEntry[] = []
  const seen = new Map<string, string>() // `${method} ${path}` → 来源文件

  for (const file of files) {
    const { method, segments } = parseRouteFileName(file)
    const honoSegments: string[] = []
    for (const seg of segments) {
      const mapped = segmentToHonoPath(seg, file)
      if (mapped !== "") honoSegments.push(mapped)
    }
    const path = honoSegments.length === 0 ? "/" : `/${honoSegments.join("/")}`

    const key = `${method} ${path}`
    const existing = seen.get(key)
    if (existing) {
      throw new Error(`[hono-file-route] 重复路由 ${method} ${path}：${existing} 与 ${file}`)
    }
    seen.set(key, file)
    entries.push({ method, path, file })
  }

  entries.sort((a, b) => compareRoutes(a.path, b.path))
  return entries
}
