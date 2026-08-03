import { describe, expect, it } from "vitest"

import {
  buildRouteEntries,
  compareRoutes,
  parsePathSegment,
  parseRouteFileName,
  segmentToHonoPath,
} from "../../src/parse"

// ---------------------------------------------------------------------------
// parsePathSegment：路径段 → token 序列
// ---------------------------------------------------------------------------

describe("parsePathSegment", () => {
  it("纯静态段", () => {
    expect(parsePathSegment("admin")).toEqual([{ type: "static", value: "admin" }])
    expect(parsePathSegment("")).toEqual([{ type: "static", value: "" }])
    expect(parsePathSegment("user-profile")).toEqual([{ type: "static", value: "user-profile" }])
  })

  it("动态参数 [id]", () => {
    expect(parsePathSegment("[id]")).toEqual([{ type: "dynamic", value: "id" }])
  })

  it("可选参数 [[id]]", () => {
    expect(parsePathSegment("[[id]]")).toEqual([{ type: "optional", value: "id" }])
  })

  it("可选重复参数 [[id]]+", () => {
    expect(parsePathSegment("[[id]]+")).toEqual([{ type: "optional-repeatable", value: "id" }])
  })

  it("catchall [...id]", () => {
    expect(parsePathSegment("[...id]")).toEqual([{ type: "catchall", value: "id" }])
  })

  it("重复参数 [id]+", () => {
    expect(parsePathSegment("[id]+")).toEqual([{ type: "repeatable", value: "id" }])
  })

  it("路由组 (group)", () => {
    expect(parsePathSegment("(admin)")).toEqual([{ type: "group", value: "admin" }])
  })

  it("段内混合参数可被解析（发射层会拒绝）", () => {
    expect(parsePathSegment("users-[id]")).toEqual([
      { type: "static", value: "users-" },
      { type: "dynamic", value: "id" },
    ])
  })

  it("路由组混入静态文本可被解析", () => {
    expect(parsePathSegment("(admin)foo")).toEqual([
      { type: "group", value: "admin" },
      { type: "static", value: "foo" },
    ])
  })

  it("非法语法：未闭合/不配对的括号抛错", () => {
    for (const bad of ["[id", "id]", "[]", "[...]", "()", "(admin", "a[b"]) {
      expect(() => parsePathSegment(bad)).toThrow(/hono-file-route/)
    }
  })
})

// ---------------------------------------------------------------------------
// segmentToHonoPath：token → Hono 路径段
// ---------------------------------------------------------------------------

describe("segmentToHonoPath", () => {
  it("静态段原样返回", () => {
    expect(segmentToHonoPath("admin")).toBe("admin")
  })

  it("index 段被删除（index.GET.ts → /）", () => {
    expect(segmentToHonoPath("index")).toBe("")
  })

  it("路由组不进入路径", () => {
    expect(segmentToHonoPath("(admin)")).toBe("")
    expect(segmentToHonoPath("(admin)foo")).toBe("foo")
  })

  it("动态参数映射为 :id", () => {
    expect(segmentToHonoPath("[id]")).toBe(":id")
  })

  it("可选参数映射为 :id?", () => {
    expect(segmentToHonoPath("[[id]]")).toBe(":id?")
  })

  it("catchall 映射为 *（Hono 通配符）", () => {
    expect(segmentToHonoPath("[...path]")).toBe("*")
  })

  it("Hono 无法表达的语法抛错（带文件名）", () => {
    expect(() => segmentToHonoPath("[id]+", "a.[id]+.GET.ts")).toThrow(/重复参数/)
    expect(() => segmentToHonoPath("[[id]]+", "a.[[id]]+.GET.ts")).toThrow(/重复参数/)
    expect(() => segmentToHonoPath("users-[id]", "users.[id].GET.ts")).toThrow(/段内混合参数/)
  })
})

// ---------------------------------------------------------------------------
// parseRouteFileName：文件名 → method + segments
// ---------------------------------------------------------------------------

describe("parseRouteFileName", () => {
  it("dot 与斜杠等价，末段为方法", () => {
    expect(parseRouteFileName("auth.login.POST.ts")).toEqual({ file: "auth.login.POST.ts", method: "POST", segments: ["auth", "login"] })
    expect(parseRouteFileName("auth/login.POST.ts")).toEqual({ file: "auth/login.POST.ts", method: "POST", segments: ["auth", "login"] })
    expect(parseRouteFileName("auth/login/POST.ts")).toEqual({ file: "auth/login/POST.ts", method: "POST", segments: ["auth", "login"] })
  })

  it("根路由：GET.ts → 空路径段", () => {
    expect(parseRouteFileName("GET.ts")).toEqual({ file: "GET.ts", method: "GET", segments: [] })
  })

  it("[id] 语法段原样保留", () => {
    expect(parseRouteFileName("user.[id].GET.ts")).toEqual({ file: "user.[id].GET.ts", method: "GET", segments: ["user", "[id]"] })
    expect(parseRouteFileName("user.[id].role.[roleId].DELETE.ts")).toEqual({
      file: "user.[id].role.[roleId].DELETE.ts",
      method: "DELETE",
      segments: ["user", "[id]", "role", "[roleId]"],
    })
  })

  it("catchall 段中的点不会被路径分隔拆开", () => {
    expect(parseRouteFileName("assets.[...path].GET.ts")).toEqual({
      file: "assets.[...path].GET.ts",
      method: "GET",
      segments: ["assets", "[...path]"],
    })
  })

  it("非法方法名抛错", () => {
    expect(() => parseRouteFileName("auth.login.TRACE.ts")).toThrow(/不是合法的 HTTP 方法/)
    expect(() => parseRouteFileName("auth.login.ts")).toThrow(/不是合法的 HTTP 方法/)
  })

  it("空路径段（连续点）抛错", () => {
    expect(() => parseRouteFileName("a..b.GET.ts")).toThrow(/空路径段/)
  })

  it("非 .ts 文件抛错", () => {
    expect(() => parseRouteFileName("a.GET.js")).toThrow(/不是 .ts 文件/)
  })
})

// ---------------------------------------------------------------------------
// buildRouteEntries：解析 + 校验 + 排序
// ---------------------------------------------------------------------------

describe("buildRouteEntries", () => {
  it("组装完整路径，静态优先于动态（更深路径优先）", () => {
    const entries = buildRouteEntries(["user.[id].GET.ts", "user.profile.GET.ts", "user.GET.ts"])
    expect(entries).toEqual([
      { method: "GET", path: "/user/profile", file: "user.profile.GET.ts" },
      { method: "GET", path: "/user/:id", file: "user.[id].GET.ts" },
      { method: "GET", path: "/user", file: "user.GET.ts" },
    ])
  })

  it("同参数数量时静态段更靠前（确定性排序）", () => {
    // 两者都含 1 个参数：/a/x/:id = [400,400,300] 应排在 /a/:id/b = [400,300,400] 之前
    const entries = buildRouteEntries(["a.[id].b.GET.ts", "a.x.[id].GET.ts"])
    expect(entries.map((e) => e.path)).toEqual(["/a/x/:id", "/a/:id/b"])
  })

  it("可选参数排在必选参数之后，通配排最后", () => {
    const entries = buildRouteEntries(["a.[...rest].GET.ts", "a.[id].GET.ts", "a.[[id]].GET.ts"])
    expect(entries.map((e) => e.path)).toEqual(["/a/:id", "/a/:id?", "/a/*"])
  })

  it("index 段被删除：user/index.GET.ts → /user", () => {
    const entries = buildRouteEntries(["user/index.GET.ts"])
    expect(entries).toEqual([{ method: "GET", path: "/user", file: "user/index.GET.ts" }])
  })

  it("路由组不进入路径", () => {
    const entries = buildRouteEntries(["(admin).overview.GET.ts"])
    expect(entries.map((e) => e.path)).toEqual(["/overview"])
  })

  it("catchall 映射为 /*", () => {
    const entries = buildRouteEntries(["assets.[...path].GET.ts"])
    expect(entries.map((e) => e.path)).toEqual(["/assets/*"])
  })

  it("重复路由（同 method + 同 path）抛错并带两个文件名", () => {
    expect(() => buildRouteEntries(["user.GET.ts", "user/index.GET.ts"])).toThrow(/重复路由 GET \/user/)
  })

  it("排序结果确定：不同输入顺序得到相同结果", () => {
    const files = ["z.GET.ts", "a.[id].GET.ts", "a.profile.GET.ts", "m.GET.ts"]
    const a = buildRouteEntries([...files].reverse())
    const b = buildRouteEntries(files)
    expect(a).toEqual(b)
    expect(a.map((e) => e.path)).toEqual(["/a/profile", "/a/:id", "/m", "/z"])
  })
})

// ---------------------------------------------------------------------------
// compareRoutes
// ---------------------------------------------------------------------------

describe("compareRoutes", () => {
  it("静态段优先于动态段", () => {
    expect(compareRoutes("/user/profile", "/user/:id")).toBeLessThan(0)
    expect(compareRoutes("/user/:id", "/user/profile")).toBeGreaterThan(0)
  })

  it("字典序兜底保证确定性", () => {
    expect(compareRoutes("/m", "/z")).toBeLessThan(0)
    expect(compareRoutes("/a/x", "/a/z")).toBeLessThan(0)
  })
})
