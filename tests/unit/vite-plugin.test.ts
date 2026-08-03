import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"

import { honoFileRoutes } from "../../src/index"

interface RouteEntry {
  method: string
  path: string
}

/** 从插件生成的虚拟模块源码中提取所有路由条目 */
const ENTRY_RE = /\{ method: "([A-Z]+)", path: "([^"]+)", handlers: r\d+ \}/g
function extractEntries(source: string): RouteEntry[] {
  return Array.from(source.matchAll(ENTRY_RE), (m) => ({ method: m[1], path: m[2] }))
}

/** 以指定项目根目录构造插件实例（与 vite 内部 hook 调用顺序一致） */
function buildPlugin(root: string, options?: { dir?: string }) {
  const plugin = honoFileRoutes(options) as unknown as {
    configResolved(config: { root: string }): void
    resolveId(id: string): string | undefined
    load(id: string): string | undefined
    handleHotUpdate: unknown
  }
  plugin.configResolved({ root })
  return plugin
}

/** 拿到插件为该项目根生成的虚拟模块源码 */
function generateSource(root: string, options?: { dir?: string; virtualModuleId?: string }): string {
  const plugin = honoFileRoutes(options) as unknown as {
    configResolved(config: { root: string }): void
    resolveId(id: string): string | undefined
    load(id: string): string | undefined
  }
  plugin.configResolved({ root })
  const id = options?.virtualModuleId ?? "virtual:routes"
  const resolved = plugin.resolveId(id)
  const source = plugin.load(resolved!)
  if (typeof source !== "string") throw new Error("Expected load() to return a module source string")
  return source
}

// ---------------------------------------------------------------------------
// 临时 fixtures
// ---------------------------------------------------------------------------

const tempDirs: string[] = []

/** 创建临时项目根，并在其 src/routes 下写入占位路由文件（文件内容无关紧要） */
function makeRoutesFixture(files: string[], subdir = "src/routes"): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "hono-file-route-test-"))
  tempDirs.push(root)
  const routesDir = path.join(root, subdir)
  mkdirSync(routesDir, { recursive: true })
  for (const file of files) {
    const full = path.join(routesDir, file)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, "export default []\n")
  }
  return root
}

/** 统计项目根下 routes 目录的 .ts 文件数（与插件 collectRouteFiles 同规则） */
function countRouteFiles(root: string, subdir = "src/routes"): number {
  function walk(dir: string): number {
    let n = 0
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) n += walk(path.join(dir, entry.name))
      else if (entry.isFile() && entry.name.endsWith(".ts")) n += 1
    }
    return n
  }
  return walk(path.join(root, subdir))
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// 虚拟模块基本行为
// ---------------------------------------------------------------------------

describe("virtual:routes 模块解析", () => {
  it("resolveId 只认虚拟模块 id，返回带 \0 前缀的 id", () => {
    const plugin = buildPlugin(makeRoutesFixture(["hello.GET.ts"]))
    expect(plugin.resolveId("virtual:routes")).toBe("\0virtual:routes")
    expect(plugin.resolveId("virtual:something-else")).toBeUndefined()
    expect(plugin.resolveId("./relative.ts")).toBeUndefined()
  })

  it("支持自定义虚拟模块 id", () => {
    const plugin = honoFileRoutes({ virtualModuleId: "virtual:my-routes" }) as unknown as {
      configResolved(config: { root: string }): void
      resolveId(id: string): string | undefined
    }
    plugin.configResolved({ root: makeRoutesFixture(["hello.GET.ts"]) })
    expect(plugin.resolveId("virtual:my-routes")).toBe("\0virtual:my-routes")
    expect(plugin.resolveId("virtual:routes")).toBeUndefined()
  })

  it("load 只处理插件解析出的 id，其它返回 undefined", () => {
    const plugin = buildPlugin(makeRoutesFixture(["hello.GET.ts"]))
    const resolved = plugin.resolveId("virtual:routes")!
    expect(plugin.load(resolved)).toBeTypeOf("string")
    expect(plugin.load("virtual:routes")).toBeUndefined()
    expect(plugin.load("/some/other/file.ts")).toBeUndefined()
  })

  it("提供 handleHotUpdate 钩子（路由文件变更时刷新）", () => {
    const plugin = buildPlugin(makeRoutesFixture(["hello.GET.ts"]))
    expect(plugin.handleHotUpdate).toBeTypeOf("function")
  })

  it("生成的路由条数与 routes 目录下 .ts 文件数一致", () => {
    const files = ["a.GET.ts", "b/c.POST.ts", "d.[id].DELETE.ts", "e/f/g.PUT.ts", "note.txt"]
    const root = makeRoutesFixture(files)
    const entries = extractEntries(generateSource(root))
    expect(entries).toHaveLength(countRouteFiles(root))
    expect(entries).toHaveLength(4)
  })

  it("支持自定义路由目录", () => {
    const root = makeRoutesFixture(["hello.GET.ts", "world.POST.ts"], "server/routes")
    const entries = extractEntries(generateSource(root, { dir: "server/routes" }))
    expect(entries).toEqual([
      { method: "GET", path: "/hello" },
      { method: "POST", path: "/world" },
    ])
  })
})

// ---------------------------------------------------------------------------
// 文件名 → 路由解析规则
// ---------------------------------------------------------------------------

describe("文件名解析规则", () => {
  it("dot 与斜杠等价：auth.login.POST.ts / auth/login.POST.ts / auth/login/POST.ts 都解析为 POST /auth/login", () => {
    for (const fixture of [
      ["auth.login.POST.ts"],
      ["auth/login.POST.ts"],
      ["auth/login/POST.ts"],
    ]) {
      const root = makeRoutesFixture(fixture)
      expect(extractEntries(generateSource(root))).toEqual([{ method: "POST", path: "/auth/login" }])
    }
  })

  it("[id] 段解析为 :id 参数", () => {
    const root = makeRoutesFixture(["todo.[id].GET.ts", "group.[id].DELETE.ts"])
    const entries = extractEntries(generateSource(root))
    expect(entries).toContainEqual({ method: "GET", path: "/todo/:id" })
    expect(entries).toContainEqual({ method: "DELETE", path: "/group/:id" })
  })

  it("[[id]] 可选参数解析为 :id?", () => {
    const root = makeRoutesFixture(["todo.[[id]].GET.ts"])
    expect(extractEntries(generateSource(root))).toEqual([{ method: "GET", path: "/todo/:id?" }])
  })

  it("[...path] catchall 解析为 /*", () => {
    const root = makeRoutesFixture(["assets.[...path].GET.ts"])
    expect(extractEntries(generateSource(root))).toEqual([{ method: "GET", path: "/assets/*" }])
  })

  it("(group) 路由组不进入路径", () => {
    const root = makeRoutesFixture(["(admin).overview.GET.ts"])
    expect(extractEntries(generateSource(root))).toEqual([{ method: "GET", path: "/overview" }])
  })

  it("index 段被删除", () => {
    const root = makeRoutesFixture(["user/index.GET.ts"])
    expect(extractEntries(generateSource(root))).toEqual([{ method: "GET", path: "/user" }])
  })

  it("忽略非 .ts 文件（.DS_Store、.js 等不进入路由表）", () => {
    const root = makeRoutesFixture(["hello.GET.ts", ".DS_Store", "not-a-route.js"])
    expect(extractEntries(generateSource(root))).toEqual([{ method: "GET", path: "/hello" }])
  })

  it("空目录生成空路由表", () => {
    const root = makeRoutesFixture([])
    expect(extractEntries(generateSource(root))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 构建期校验
// ---------------------------------------------------------------------------

describe("构建期校验", () => {
  it("重复路由（同 method + 同 path）在构建期抛错", () => {
    const root = makeRoutesFixture(["user.GET.ts", "user/index.GET.ts"])
    expect(() => generateSource(root)).toThrow(/重复路由 GET \/user/)
  })

  it("重复的 [id] 与静态路由并存不误报", () => {
    const root = makeRoutesFixture(["user.profile.GET.ts", "user.[id].GET.ts"])
    const entries = extractEntries(generateSource(root))
    expect(entries.map((e) => e.path)).toEqual(["/user/profile", "/user/:id"])
  })

  it("非法语法（未闭合参数）在构建期抛错并带文件名", () => {
    const root = makeRoutesFixture(["bad.[id.GET.ts"])
    expect(() => generateSource(root)).toThrow(/bad\.\[id\.GET\.ts/)
  })
})

// ---------------------------------------------------------------------------
// 路由排序：静态段优先于动态段
// ---------------------------------------------------------------------------

describe("路由排序", () => {
  it("静态段优先于动态段：/user/profile 排在 /user/:id 之前", () => {
    const root = makeRoutesFixture(["user.[id].GET.ts", "user.profile.GET.ts"])
    const paths = extractEntries(generateSource(root)).map((e) => e.path)
    expect(paths).toEqual(["/user/profile", "/user/:id"])
  })

  it("同参数数量时，静态段位置更靠前的路由优先", () => {
    const root = makeRoutesFixture(["a.[id].b.GET.ts", "a.x.[id].GET.ts"])
    const paths = extractEntries(generateSource(root)).map((e) => e.path)
    expect(paths).toEqual(["/a/x/:id", "/a/:id/b"])
  })

  it("静态段更深的路径优先于浅路径", () => {
    const root = makeRoutesFixture(["admin.todo.[id].GET.ts", "admin.todo.GET.ts"])
    expect(extractEntries(generateSource(root)).map((e) => e.path)).toEqual(["/admin/todo/:id", "/admin/todo"])
  })

  it("排序结果确定：多次生成结果一致，不依赖文件写入顺序", () => {
    const root = makeRoutesFixture(["z.GET.ts", "a.[id].GET.ts", "a.profile.GET.ts", "m.GET.ts"])
    const first = extractEntries(generateSource(root))
    const second = extractEntries(generateSource(root))
    expect(first).toEqual(second)
    expect(first.map((e) => e.path)).toEqual(["/a/profile", "/a/:id", "/m", "/z"])
  })
})

// ---------------------------------------------------------------------------
// 真实项目路由快照：用真实路由文件名验证插件能完整、正确地解析
// ---------------------------------------------------------------------------

describe("真实项目路由快照", () => {
  // 从 notodo-api 项目 src/routes 抽取的代表性文件名
  // （覆盖全部方法、dot/斜杠混写、[id] 参数、深层嵌套）
  const REAL_ROUTE_FILES = [
    "user.[id].role.[roleId].DELETE.ts",
    "admin/todo.[id].DELETE.ts",
    "user.profile.DELETE.ts",
    "group.[id].DELETE.ts",
    "auth/mfa.passkey.GET.ts",
    "todo.[id].occurrence.GET.ts",
    "admin/overview.GET.ts",
    "user.profile.GET.ts",
    "todo.[id].GET.ts",
    "basic-settings.GET.ts",
    "auth/login.mfa.passkey.start.POST.ts",
    "auth/api-key.[id].revoke.POST.ts",
    "auth/api-key.POST.ts",
    "auth/login.POST.ts",
    "group.reorder.POST.ts",
    "user.[id].password.POST.ts",
    "todo.[id].execution.POST.ts",
    "view.reorder.POST.ts",
    "admin/todo.[id].PUT.ts",
    "role.[id].permission.PUT.ts",
    "user.[id].PUT.ts",
  ]

  const REAL_ROUTES: RouteEntry[] = [
    { method: "DELETE", path: "/user/:id/role/:roleId" },
    { method: "DELETE", path: "/admin/todo/:id" },
    { method: "DELETE", path: "/user/profile" },
    { method: "DELETE", path: "/group/:id" },
    { method: "GET", path: "/auth/mfa/passkey" },
    { method: "GET", path: "/todo/:id/occurrence" },
    { method: "GET", path: "/admin/overview" },
    { method: "GET", path: "/user/profile" },
    { method: "GET", path: "/todo/:id" },
    { method: "GET", path: "/basic-settings" },
    { method: "POST", path: "/auth/login/mfa/passkey/start" },
    { method: "POST", path: "/auth/api-key/:id/revoke" },
    { method: "POST", path: "/auth/api-key" },
    { method: "POST", path: "/auth/login" },
    { method: "POST", path: "/group/reorder" },
    { method: "POST", path: "/user/:id/password" },
    { method: "POST", path: "/todo/:id/execution" },
    { method: "POST", path: "/view/reorder" },
    { method: "PUT", path: "/admin/todo/:id" },
    { method: "PUT", path: "/role/:id/permission" },
    { method: "PUT", path: "/user/:id" },
  ]

  it("全部真实路由文件都被正确解析，且无缺失、无多余", () => {
    const root = makeRoutesFixture(REAL_ROUTE_FILES)
    const entries = extractEntries(generateSource(root))
    expect(entries).toHaveLength(REAL_ROUTE_FILES.length)
    expect(entries).toEqual(expect.arrayContaining(REAL_ROUTES))
  })
})
