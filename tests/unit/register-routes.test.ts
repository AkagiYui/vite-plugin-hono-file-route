import { Hono } from "hono"
import type { Handler } from "hono"
import { describe, expect, it } from "vitest"

import { registerRoutes } from "../../src/index"
import type { RouteRegistration } from "../../src/index"

describe("registerRoutes", () => {
  it("把路由表注册到 Hono 应用并可被请求", async () => {
    const app = new Hono()
    const hello: Handler = (c) => c.text("ok")

    registerRoutes(app, [{ method: "GET", path: "/hello", handlers: [hello] }])

    const res = await app.request("/hello")
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("ok")
  })

  it("支持多方法多路径与参数路由", async () => {
    const app = new Hono()
    const echo: Handler = (c) => c.json({ id: c.req.param("id") })
    const create: Handler = (c) => c.text("created", 201)
    const routes: RouteRegistration[] = [
      { method: "GET", path: "/user/:id", handlers: [echo] },
      { method: "POST", path: "/user", handlers: [create] },
    ]

    registerRoutes(app, routes)

    const get = await app.request("/user/42")
    expect(get.status).toBe(200)
    expect(await get.json()).toEqual({ id: "42" })

    const post = await app.request("/user", { method: "POST" })
    expect(post.status).toBe(201)
  })

  it("多个 handler 按顺序执行（前置中间件语义）", async () => {
    const app = new Hono()
    const seen: string[] = []
    const first: Handler = async (c, next) => {
      seen.push("first")
      await next()
    }
    const second: Handler = (c) => {
      seen.push("second")
      return c.text("done")
    }

    registerRoutes(app, [{ method: "GET", path: "/chain", handlers: [first, second] }])

    const res = await app.request("/chain")
    expect(res.status).toBe(200)
    expect(seen).toEqual(["first", "second"])
  })

  it("未匹配的路径返回 404", async () => {
    const app = new Hono()
    const hello: Handler = (c) => c.text("ok")

    registerRoutes(app, [{ method: "GET", path: "/hello", handlers: [hello] }])

    const res = await app.request("/nope")
    expect(res.status).toBe(404)
  })
})
