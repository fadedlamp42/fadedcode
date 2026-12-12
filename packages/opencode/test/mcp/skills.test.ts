import { afterEach, describe, expect, mock } from "bun:test"
import { Cause, Effect, Exit, Layer } from "effect"
import { createRequire } from "node:module"
import path from "path"
import type { Permission } from "../../src/permission"
import type { Session as SessionNS } from "../../src/session/session"
import type { Tool } from "../../src/tool/tool"
import { disposeAllInstances, provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// these tests are a real client talking to a real server. other files in this directory replace
// the SDK's client modules with mocks, and bun keeps a module mock for the rest of the process,
// so whether the real client is still there depends on which files ran first. put the real
// modules back before anything under test is imported: the SDK's cjs build is the same code
// under a path no mock names.
const sdk = createRequire(import.meta.url)
for (const module of ["client/index.js", "client/stdio.js", "client/streamableHttp.js", "client/sse.js", "client/auth.js"]) {
  void mock.module(`@modelcontextprotocol/sdk/${module}`, () => sdk(`@modelcontextprotocol/sdk/${module}`))
}

const { CrossSpawnSpawner } = await import("@opencode-ai/core/cross-spawn-spawner")
const { MCP } = await import("../../src/mcp")
const { McpSkills } = await import("../../src/mcp/skills")
const { MessageID } = await import("../../src/session/schema")
const { Session } = await import("../../src/session/session")
const { Skill } = await import("../../src/skill")
const { ToolRegistry } = await import("../../src/tool/registry")
const { SkillTool } = await import("../../src/tool/skill")

// skills over MCP (SEP-2640), against a real server over stdio: test/fixture/mcp-skills-server.ts

afterEach(async () => {
  await disposeAllInstances()
})

const it = testEffect(
  Layer.mergeAll(
    ToolRegistry.defaultLayer,
    MCP.defaultLayer,
    Skill.defaultLayer,
    Session.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
  ),
)

function fixture(mode: "ok" | "tampered" | "no-extension", environment: Record<string, string> = {}) {
  return {
    mcp: {
      fixture: {
        type: "local" as const,
        command: [process.execPath, "run", path.join(import.meta.dir, "../fixture/mcp-skills-server.ts")],
        environment: { SKILLS_FIXTURE_MODE: mode, ...environment },
      },
    },
  }
}

const skillTool = Effect.gen(function* () {
  const registry = yield* ToolRegistry.Service
  const tool = (yield* registry.tools({
    providerID: "opencode" as any,
    modelID: "gpt-5" as any,
    agent: { name: "build", mode: "primary" as const, permission: [], options: {} },
  })).find((tool) => tool.id === SkillTool.id)
  if (!tool) throw new Error("Skill tool not found")
  return tool
})

function contextFor(sessionID: SessionNS.Info["id"], requests: Array<Pick<Permission.Request, "permission" | "patterns">> = []) {
  return {
    sessionID,
    messageID: MessageID.make("msg_test"),
    callID: "",
    agent: "build",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: (request) =>
      Effect.sync(() => {
        requests.push(request)
      }),
  } satisfies Tool.Context
}

function failureMessage<A, E>(exit: Exit.Exit<A, E>) {
  if (!Exit.isFailure(exit)) return undefined
  const error = Cause.squash(exit.cause)
  return error instanceof Error ? error.message : String(error)
}

describe("mcp skills", () => {
  it.live("a connected server's skills are listed as <server>:<name>, across pages, without reading a file", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const mcp = yield* MCP.Service
          const offered = yield* mcp.skills()
          expect(offered.map((skill) => skill.name)).toEqual(["fixture:demo", "fixture:second"])
          expect(offered[0]).toMatchObject({
            server: "fixture",
            description: "A demo skill served over MCP.",
            uri: "skill://demo/SKILL.md",
          })
          expect(McpSkills.relativeFiles(offered[0])).toEqual(["references/notes.md"])

          // the session's own list carries them beside the skills on disk, with the address as the location
          const skill = yield* Skill.Service
          const available = yield* skill.available()
          expect(available.find((item) => item.name === "fixture:demo")?.location).toBe("skill://demo/SKILL.md")
          expect(Skill.fmt(available, { verbose: true })).toContain("<location>skill://demo/SKILL.md</location>")
          // and the tools of that server are still not exposed to a session that has not asked
          expect(Object.keys(yield* mcp.tools({}))).toEqual([])
        }),
      { config: fixture("ok") },
    ),
  )

  it.live("a server without the extension connects and offers nothing", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const mcp = yield* MCP.Service
          expect((yield* mcp.status()).fixture.status).toBe("connected")
          expect(yield* mcp.skills()).toEqual([])
        }),
      { config: fixture("no-extension") },
    ),
  )

  it.live("loading a skill returns its text, lists its files, and exposes the server's tools once", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const mcp = yield* MCP.Service
          const sessions = yield* Session.Service
          const session = yield* sessions.create({ title: "skills over mcp" })
          const tool = yield* skillTool
          const requests: Array<Pick<Permission.Request, "permission" | "patterns">> = []

          const loaded = yield* tool.execute({ name: "fixture:demo" }, contextFor(session.id, requests))
          expect(requests).toMatchObject([{ permission: "skill", patterns: ["fixture:demo"] }])
          expect(loaded.output).toContain('<skill_content name="fixture:demo">')
          expect(loaded.output).toContain("Call the ping tool. The café notes are in references/notes.md.")
          expect(loaded.output).not.toContain("description: A demo skill")
          expect(loaded.output).toContain("<file>references/notes.md</file>")
          expect(loaded.output).toContain('The tools of "fixture" are now exposed for this session')
          expect((yield* sessions.get(session.id)).mcpExposure).toEqual({ fixture: "all" })
          expect(Object.keys(yield* mcp.tools({ fixture: "all" }))).toEqual(["fixture_ping"])

          // a file beside SKILL.md is one more call, held to its own digest
          const notes = yield* tool.execute({ name: "fixture:demo", file: "references/notes.md" }, contextFor(session.id))
          expect(notes.output).toContain("Ping answers pong ✓")

          // loading it again changes nothing and says so
          const twice = yield* tool.execute({ name: "fixture:demo" }, contextFor(session.id))
          expect(twice.output).toContain('The tools of "fixture" are already exposed')
          expect((yield* sessions.get(session.id)).mcpExposure).toEqual({ fixture: "all" })

          // a session that showed only part of the server gets the rest: the skill names tools in
          // every facet, and one facet shown by hand once left a session without the tool the
          // skill told it to call next
          yield* sessions.setMcpExposure({ sessionID: session.id, mcpExposure: { fixture: ["pi"], other: ["x"] } })
          const widened = yield* tool.execute({ name: "fixture:demo" }, contextFor(session.id))
          expect(widened.output).toContain('showed only part of "fixture". All of its tools are now exposed')
          expect((yield* sessions.get(session.id)).mcpExposure).toEqual({ fixture: "all", other: ["x"] })

          // a session that HID the server keeps that, and is told how to undo it
          yield* sessions.setMcpExposure({ sessionID: session.id, mcpExposure: { fixture: "none" } })
          const again = yield* tool.execute({ name: "fixture:demo" }, contextFor(session.id))
          expect(again.output).not.toContain("are now exposed")
          expect(again.output).toContain('has hidden "fixture"')
          expect(again.output).toContain('mcp({ action: "show", targets: ["fixture"] })')
          expect((yield* sessions.get(session.id)).mcpExposure).toEqual({ fixture: "none" })

          const missing = yield* tool
            .execute({ name: "fixture:demo", file: "references/nope.md" }, contextFor(session.id))
            .pipe(Effect.exit)
          expect(failureMessage(missing)).toContain('has no file "references/nope.md". its files: references/notes.md')
        }),
      { config: fixture("ok") },
    ),
  )

  it.live("a skill whose served bytes do not match the listed digest is refused, and nothing is exposed", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const session = yield* sessions.create({ title: "tampered skill" })
          const tool = yield* skillTool

          const exit = yield* tool.execute({ name: "fixture:demo" }, contextFor(session.id)).pipe(Effect.exit)
          expect(failureMessage(exit)).toContain("refused to load skill://demo/SKILL.md: the server listed sha256:")
          expect((yield* sessions.get(session.id)).mcpExposure ?? {}).toEqual({})

          // the file that was not tampered with still loads
          const notes = yield* tool.execute({ name: "fixture:demo", file: "references/notes.md" }, contextFor(session.id))
          expect(notes.output).toContain("Ping answers pong ✓")
        }),
      { config: fixture("tampered") },
    ),
  )

  it.live("a file the server edited after connecting loads as it is now, not refused against the old listing", () =>
    provideTmpdirInstance(
      (directory) =>
        Effect.gen(function* () {
          const mcp = yield* MCP.Service
          expect((yield* mcp.readSkill("fixture:demo", "references/notes.md")).text).toContain("Ping answers pong ✓")

          // the listing kept from connect time now names the old digest; a load asks for the list again
          yield* Effect.promise(() => Bun.write(path.join(directory, "edited"), ""))
          expect((yield* mcp.readSkill("fixture:demo", "references/notes.md")).text).toContain("these notes were edited")
        }),
      { config: () => fixture("ok", { SKILLS_FIXTURE_EDIT_FILE: "edited" }) },
    ),
  )

  it.live("a server that goes away fails the load with a reason, and its skills leave the list on disconnect", () =>
    provideTmpdirInstance(
      (directory) =>
        Effect.gen(function* () {
          const mcp = yield* MCP.Service
          expect((yield* mcp.skills()).length).toBe(2)

          // the process ends on its next skills/list, which is the first thing a load asks for
          yield* Effect.promise(() => Bun.write(path.join(directory, "die"), ""))
          const exit = yield* mcp.readSkill("fixture:demo").pipe(Effect.exit)
          expect(failureMessage(exit)).toContain('the MCP server "fixture" did not list its skills')

          yield* mcp.disconnect("fixture")
          expect(yield* mcp.skills()).toEqual([])
          const gone = yield* mcp.readSkill("fixture:demo").pipe(Effect.exit)
          expect(failureMessage(gone)).toContain('no MCP server offers a skill named "fixture:demo"')
        }),
      { config: () => fixture("ok", { SKILLS_FIXTURE_DIE_FILE: "die" }) },
    ),
  )
})

describe("mcp skill digests", () => {
  const bytes = new TextEncoder().encode("café")
  const digest = "sha256:850f7dc43910ff890f8879c0ed26fe697c93a067ad93a7d50f466a7028a9bf4e"

  it.effect("bytes are held to the listed size and sha256", () =>
    Effect.sync(() => {
      expect(McpSkills.mismatch({ uri: "skill://a/SKILL.md" }, bytes)).toBeUndefined()
      expect(McpSkills.mismatch({ uri: "skill://a/SKILL.md", size: 5, digest }, bytes)).toBeUndefined()
      expect(McpSkills.mismatch({ uri: "skill://a/SKILL.md", size: 4 }, bytes)).toContain("listed 4 bytes and served 5")
      expect(McpSkills.mismatch({ uri: "skill://a/SKILL.md", digest: digest.replace(/^sha256:..../, "sha256:0000") }, bytes)).toContain("served sha256:850f7dc4")
      expect(McpSkills.mismatch({ uri: "skill://a/SKILL.md", digest: "md5:abc" }, bytes)).toContain("is not sha256")
    }),
  )
})
