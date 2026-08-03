import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { build } from "vite"
import { afterAll, describe, expect, it } from "vitest"

import { honoFileRoutes } from "../../src/index"

const tempDirs: string[] = []

function makeProject(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "hono-file-route-e2e-"))
  tempDirs.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

async function buildProject(root: string, pluginOptions?: Parameters<typeof honoFileRoutes>[0]) {
  return build({
    configFile: false,
    root,
    logLevel: "error",
    plugins: [honoFileRoutes(pluginOptions)],
    build: {
      outDir: "dist",
      lib: {
        entry: path.join(root, "index.ts"),
        formats: ["es"],
        fileName: "index",
      },
    },
  })
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

describe("真实 Vite 构建", () => {
  it("虚拟模块路由被注册进产物", async () => {
    const root = makeProject({
      "index.ts": `import { routes } from "virtual:routes"\nexport { routes }\n`,
      "src/routes/index.GET.ts": "export default []\n",
      "src/routes/auth/login.POST.ts": "export default []\n",
      "src/routes/user.[id].GET.ts": "export default []\n",
      "src/routes/user.profile.DELETE.ts": "export default []\n",
      "src/routes/(admin).overview.GET.ts": "export default []\n",
      "src/routes/assets.[...path].GET.ts": "export default []\n",
    })

    await buildProject(root)

    const code = readFileSync(path.join(root, "dist", "index.mjs"), "utf-8")
    expect(code).toContain('method: "GET"')
    expect(code).toContain('path: "/"')
    expect(code).toContain('path: "/auth/login"')
    expect(code).toContain('path: "/user/profile"')
    expect(code).toContain('path: "/user/:id"')
    expect(code).toContain('path: "/overview"') // 路由组不进入路径
    expect(code).toContain('path: "/assets/*"') // catchall
  })

  it("构建期校验：重复路由直接使构建失败", async () => {
    const root = makeProject({
      "index.ts": `import { routes } from "virtual:routes"\nexport { routes }\n`,
      "src/routes/user.GET.ts": "export default []\n",
      "src/routes/user/index.GET.ts": "export default []\n",
    })

    await expect(buildProject(root)).rejects.toThrow(/重复路由 GET \/user/)
  })

  it("自定义路由目录与自定义虚拟模块 id", async () => {
    const root = makeProject({
      "index.ts": `import { routes } from "virtual:my-routes"\nexport { routes }\n`,
      "server/api/hello.GET.ts": "export default []\n",
      "server/api/world.POST.ts": "export default []\n",
    })

    await buildProject(root, { dir: "server/api", virtualModuleId: "virtual:my-routes" })

    const code = readFileSync(path.join(root, "dist", "index.mjs"), "utf-8")
    expect(code).toContain('path: "/hello"')
    expect(code).toContain('path: "/world"')
  })
})
