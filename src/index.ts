/**
 * vite-plugin-hono-file-route
 *
 * 按文件名约定生成 Hono 路由的 Vite 插件。在构建时扫描路由目录，把文件名
 * 解析为 HTTP 方法和路由路径（[id] 语法），生成虚拟模块 `virtual:routes`，
 * 供应用在入口一次性注册到 Hono：
 *
 * ```ts
 * import { Hono } from "hono"
 * import { routes } from "virtual:routes"
 *
 * const app = new Hono()
 * for (const { method, path, handlers } of routes) {
 *   app.on(method, path, ...handlers)
 * }
 * ```
 *
 * 文件命名规则：
 * - `/` 和 `.` 均视为路径分隔符，最后一段为 HTTP 方法，其余为路径段
 * - `[id]` → `:id`（动态参数）、`[[id]]` → `:id?`（可选）、`[...id]` → `*`（通配）
 * - `(group)` 路由组不进入路径，`index` 段会被删除
 * - 以下写法等价: auth.login.POST.ts | auth/login.POST.ts | auth/login/POST.ts
 *
 * 解析与校验逻辑在 parse.ts（纯函数，独立测试）。
 */

import fs from "node:fs"
import path from "node:path"

import type { Hono } from "hono"
import type { H } from "hono/types"
import type { ModuleNode, Plugin } from "vite"

import { buildRouteEntries } from "./parse"
import type { ParsedRouteFile, RouteEntry, SegmentToken, SegmentTokenType } from "./parse"

export interface FileRoutesOptions {
  /** 路由目录（相对 Vite root），默认 "src/routes" */
  dir?: string
  /** 虚拟模块 id，默认 "virtual:routes" */
  virtualModuleId?: string
}

const DEFAULT_DIR = "src/routes"
const DEFAULT_VIRTUAL_MODULE_ID = "virtual:routes"

/** 路径转正斜杠（Windows 下 path.resolve 会返回反斜杠，在 import 字符串里会被当作转义符） */
function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/")
}

function collectRouteFiles(dir: string, baseDir = dir): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectRouteFiles(fullPath, baseDir))
      continue
    }

    if (!entry.isFile() || !entry.name.endsWith(".ts")) {
      continue
    }

    files.push(path.relative(baseDir, fullPath).replace(/\\/g, "/"))
  }

  return files
}

export function honoFileRoutes(options: FileRoutesOptions = {}): Plugin {
  const dir = options.dir ?? DEFAULT_DIR
  const virtualModuleId = options.virtualModuleId ?? DEFAULT_VIRTUAL_MODULE_ID
  const resolvedId = `\0${virtualModuleId}`

  // routes 目录的绝对路径，在 configResolved 中确定
  let routesDir: string
  let virtualModule: ModuleNode | undefined

  return {
    name: "vite-plugin-hono-file-route",

    configResolved(config) {
      routesDir = path.resolve(config.root, dir)
    },

    resolveId(id) {
      if (id === virtualModuleId) {
        return resolvedId
      }
    },

    load(id) {
      if (id !== resolvedId) return

      // 解析 → 校验（重复/非法路径）→ 排序，任何错误都会在构建期暴露
      const routes = buildRouteEntries(collectRouteFiles(routesDir))

      // 使用绝对路径导入：相对路径在虚拟模块（\0virtual:routes）中无法被 Vite 6/7 正确解析
      const imports = routes.map((r, i) => `import r${i} from "${toPosixPath(path.resolve(routesDir, r.file))}"`).join("\n")
      const entries = routes.map((r, i) => `  { method: "${r.method}", path: "${r.path}", handlers: r${i} }`).join(",\n")

      return `${imports}\n\nexport const routes = [\n${entries}\n]\n`
    },

    async handleHotUpdate(ctx) {
      if (!ctx.file.startsWith(routesDir + path.sep)) return

      // 使虚拟模块失效，触发重新生成路由表
      virtualModule ??= ctx.server.moduleGraph.getModuleById(resolvedId)
      if (virtualModule) {
        ctx.server.moduleGraph.invalidateModule(virtualModule)
      }

      // 后端 dev 场景：整包刷新，让入口重新 import 虚拟模块并注册新路由
      ctx.server.ws.send({ type: "full-reload" })
      return []
    },
  }
}

/**
 * 一条可注册到 Hono 的路由：与 virtual:routes 导出的路由表结构一致。
 */
export interface RouteRegistration {
  method: string
  path: string
  handlers: H[]
}

/**
 * 把虚拟模块导出的路由表一次性注册到 Hono 应用。
 *
 * 与手写循环等价：
 * ```ts
 * for (const { method, path, handlers } of routes) app.on(method, path, ...handlers)
 * ```
 * 需要自定义注册方式（改 path、插中间件、按前缀过滤等）时，仍可直接遍历 `routes`。
 */
export function registerRoutes(app: Hono, routes: readonly RouteRegistration[]): void {
  for (const { method, path, handlers } of routes) {
    app.on(method, path, ...(handlers as [H]))
  }
}

export type {
  ParsedRouteFile,
  RouteEntry,
  SegmentToken,
  SegmentTokenType,
}

export {
  buildRouteEntries,
  compareRoutes,
  parsePathSegment,
  parseRouteFileName,
  segmentToHonoPath,
} from "./parse"
