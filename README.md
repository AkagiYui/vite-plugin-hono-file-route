# vite-plugin-hono-file-route

[![npm version](https://img.shields.io/npm/v/vite-plugin-hono-file-route)](https://npmx.dev/package/vite-plugin-hono-file-route)
[![npm downloads](https://img.shields.io/npm/dm/vite-plugin-hono-file-route)](https://npmx.dev/package/vite-plugin-hono-file-route)
[![npm license](https://img.shields.io/npm/l/vite-plugin-hono-file-route)](https://npmx.dev/package/vite-plugin-hono-file-route)

Vite 插件：按文件名约定把 `routes` 目录编译为 Hono 路由表。在构建期扫描路由文件，把文件名解析为 HTTP 方法与路径，生成虚拟模块 `virtual:routes`，应用通过 `registerRoutes` 一行注册全部路由。专为 Hono 后端（含 Cloudflare Workers / Bun / Node 环境）设计。

```ts
// src/routes/user.[id].GET.ts
export default (c: Context) => c.json({ id: c.req.param("id") })
```

```ts
// index.ts — 注册全部路由只需一行
import { Hono } from "hono"
import { registerRoutes } from "vite-plugin-hono-file-route"
import { routes } from "virtual:routes"

const app = new Hono()
registerRoutes(app, routes)
```

## 特性

- **文件名即路由**：`auth.login.POST.ts` → `POST /auth/login`，`.` 与 `/` 均可作路径分隔符，`$id` 时代已过去，现在是 `[id]` 家族语法
- **完整参数语法**：`[id]` 动态、`[[id]]` 可选、`[...path]` catchall、`(group)` 路由组、`index` 特判
- **构建期校验**：重复路由、非法方法、空路径段、未闭合参数、Hono 无法表达的语法（重复参数 / 段内混合），全部在构建期报错并**带文件名**，绝不静默
- **确定性排序**：静态段优先于动态段（逐段打分 + 字典序兜底），不依赖文件遍历顺序，避免动态路由遮蔽静态路由
- **HMR**：路由文件增删改时自动使虚拟模块失效并触发刷新，dev 模式下改路由无需重启
- **零运行时依赖**：本体无 dependencies，仅要求 `vite` 与 `hono` 作为 peer
- **`registerRoutes` 一行注册**：内置辅助函数把 `virtual:routes` 批量注册到 Hono，开箱即用；需要自定义（改 path、插中间件）时仍可直接遍历 `routes`
- **纯函数核心**：解析逻辑与 Vite 解耦（`src/parse.ts`），可独立测试与复用

## 安装

```bash
npm i -D vite-plugin-hono-file-route
# 或
pnpm add -D vite-plugin-hono-file-route
```

插件本身不依赖 `hono` 的实现细节，但它生成的路由表是给 Hono 用的，请确保项目已安装 `hono`：

```bash
npm i hono
```

## 使用

### 1. 配置插件

```ts
// vite.config.ts
import { defineConfig } from "vite"
import { honoFileRoutes } from "vite-plugin-hono-file-route"

export default defineConfig({
  plugins: [honoFileRoutes()],
})
```

### 2. 按约定创建路由文件

```ts
// src/routes/index.GET.ts → GET /
export default (c: Context) => c.text("Hello NoTodo!")

// src/routes/auth/login.POST.ts → POST /auth/login
export default (c: Context) => c.json({ ok: true })

// src/routes/user.[id].GET.ts → GET /user/:id
export default (c: Context) => c.json({ id: c.req.param("id") })

// src/routes/user.profile.DELETE.ts → DELETE /user/profile
export default (c: Context) => c.json({ deleted: true })

// src/routes/assets.[...path].GET.ts → GET /assets/*
export default (c: Context) => c.text(c.req.raw.url) // 通配内容需自行解析 URL
```

### 3. 在入口注册

```ts
// src/index.ts
import { Hono } from "hono"
import { registerRoutes } from "vite-plugin-hono-file-route"
import { routes } from "virtual:routes"

const app = new Hono()
registerRoutes(app, routes)

export default app
```

`registerRoutes` 与下面的手动循环等价：

```ts
for (const { method, path, handlers } of routes) {
  app.on(method, path, ...handlers)
}
```

### 自定义注册（手动循环）

`routes` 是普通数组，注册前可以任意变换——自动注册函数无法覆盖的场景都可以直接写循环：

```ts
// 全局加前缀
for (const { method, path, handlers } of routes) {
  app.on(method, `/api${path}`, ...handlers)
}

// 按前缀过滤并插入前置中间件
for (const { method, path, handlers } of routes) {
  if (path.startsWith("/todo")) {
    app.on(method, path, requireScope("todo:write"), ...handlers)
  } else {
    app.on(method, path, ...handlers)
  }
}
```

## 文件名语法

`.` 与 `/` 均视为路径分隔符，最后一段为 HTTP 方法，其余为路径段。以下写法等价：

```
auth.login.POST.ts
auth/login.POST.ts
auth/login/POST.ts
```

### 参数语法（[id] 家族）

| 写法 | 生成路径 | 说明 |
|---|---|---|
| `user.[id].GET.ts` | `GET /user/:id` | 动态参数 |
| `todo.[[id]].GET.ts` | `GET /todo/:id?` | 可选参数（Hono 注册时展开） |
| `assets.[...path].GET.ts` | `GET /assets/*` | catchall 通配 |
| `user/index.GET.ts` | `GET /user` | `index` 段被删除 |
| `(admin).overview.GET.ts` | `GET /overview` | 路由组不进入路径 |
| `user.[id]+.GET.ts` | ❌ 构建期报错 | 重复参数 Hono 不支持 |
| `users-[id].GET.ts` | ❌ 构建期报错 | 段内混合参数 Hono 无法表达 |

### HTTP 方法

文件名末段必须是 `GET` / `POST` / `PUT` / `DELETE` / `PATCH` / `OPTIONS` / `HEAD` 之一，其余（如 `TRACE`）会在构建期报错。

## 配置

```ts
interface FileRoutesOptions {
  /** 路由目录（相对 Vite root），默认 "src/routes" */
  dir?: string
  /** 虚拟模块 id，默认 "virtual:routes" */
  virtualModuleId?: string
}
```

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `dir` | `string` | `"src/routes"` | 扫描的路由目录，相对 Vite root。可设为 `"server/api"` 等任意目录 |
| `virtualModuleId` | `string` | `"virtual:routes"` | 生成的虚拟模块 id，多个插件实例共存时用于区分 |

```ts
// 自定义目录与虚拟模块 id
honoFileRoutes({
  dir: "server/api",
  virtualModuleId: "virtual:api-routes",
})
```

## 排序规则

插件按「静态段优先于动态段」对路由排序（逐段打分：静态 `400` > 动态 `300` > 可选 `100` > 通配 `50`，分数相同按字典序兜底），保证结果确定、不依赖文件系统遍历顺序：

```text
/user/profile     (先)
/user/:id
/user/:id?
/assets/*
```

这样即使 `GET /user/:id` 与 `GET /user/profile` 并存，Hono 的先注册先匹配也不会发生动态路由遮蔽静态路由。

## 构建期校验

插件在扫描阶段执行全部校验，任何错误都会导致构建失败并指出具体文件：

```text
[hono-file-route] 重复路由 GET /user：user.GET.ts 与 user/index.GET.ts
[hono-file-route] bad.[id.GET.ts 路径段 "bad.[id"：存在未闭合或不配对的 [ ] ( )
[hono-file-route] a.[id]+.GET.ts 路径段 "[id]+"：重复参数（[x]+ / [[x]]+）Hono 不支持
```

## 与其它方案对比

| 特性 | 本插件 | hono-fsr | hono-file-router | unrouting |
|---|---|---|---|---|
| 面向框架 | Hono | Hono | Hono | vue-router / rou3 / RegExp |
| 虚拟模块（构建期） | ✅ `virtual:routes` | ❌ manifest 文件 | ❌ 运行时 `import()` | ❌（通用解析库） |
| 方法进文件名 | ✅ 末段大写 | ✅ 文件内导出 | ✅ `GET.ts` 文件 | — |
| `[id]` 参数语法 | ✅ | ✅ | ✅ | ✅ |
| `[[id]]` 可选 / `[...id]` catchall | ✅ | ✅ | ❌（README 列为待办） | ✅ |
| 静态优先排序 | ✅ 逐段打分 + 字典序 | ✅ | ❌ 未实现 | ✅ |
| 重复路由检测 | ✅ | ❌ | ❌ | ✅ |
| 非法路径校验 | ✅ | ❌ | ❌ | 部分 |
| HMR | ✅ 虚拟模块失效 + 刷新 | CLI watch | ❌ | ✅ 增量树 |
| 维护状态 | 活跃 | 停更（2025-08） | 已死（2024-10） | 活跃 |

## 测试覆盖

- 单元测试（`tests/unit`）：解析核心（全部参数语法、非法路径、重复检测、排序确定性）、插件 hook 行为（resolveId / load / handleHotUpdate / 自定义配置）
- 集成测试（`tests/e2e`）：真实 Vite 构建，验证虚拟模块路由进入产物、重复路由使构建失败、自定义目录与虚拟模块 id

## License

MIT
