import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "fs"
import path from "path"
import { Effect } from "effect"
import { Global } from "@opencode-ai/core/global"
import { McpAuth } from "../../src/mcp/auth"

const authFile = path.join(Global.Path.data, "mcp-auth.json")

const run = <A>(body: (auth: McpAuth.Interface) => Effect.Effect<A>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* body(yield* McpAuth.Service)
    }).pipe(Effect.provide(McpAuth.defaultLayer)),
  )

const leftovers = () => readdirSync(Global.Path.data).filter((name) => name.startsWith("mcp-auth.json"))

afterEach(() => {
  for (const name of leftovers()) rmSync(path.join(Global.Path.data, name))
})

describe("McpAuth with a torn mcp-auth.json", () => {
  // the shape seen three times in Nov 2026: valid entries, closing brace
  // replaced by a NUL byte. every remote MCP server read this file and died.
  const torn = '{\n  "notion": {\n    "serverUrl": "https://mcp.notion.com/mcp"\n  }\n\u0000'

  test("reads as empty instead of failing every remote server", async () => {
    mkdirSync(Global.Path.data, { recursive: true })
    writeFileSync(authFile, torn)

    expect(await run((auth) => auth.all())).toEqual({})
  })

  test("keeps the torn file aside before anything overwrites it", async () => {
    mkdirSync(Global.Path.data, { recursive: true })
    writeFileSync(authFile, torn)

    await run((auth) => auth.set("linear", { serverUrl: "https://mcp.linear.app/mcp" }))

    const preserved = leftovers().filter((name) => name.includes(".corrupt-"))
    expect(preserved.length).toBe(1)
    expect(readFileSync(path.join(Global.Path.data, preserved[0]!), "utf8")).toBe(torn)
    expect(JSON.parse(readFileSync(authFile, "utf8"))).toEqual({
      linear: { serverUrl: "https://mcp.linear.app/mcp" },
    })
  })

  test("a missing file is simply empty and leaves nothing behind", async () => {
    expect(existsSync(authFile)).toBe(false)
    expect(await run((auth) => auth.all())).toEqual({})
    expect(leftovers()).toEqual([])
  })
})
