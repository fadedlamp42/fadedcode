import path from "path"
import { pathToFileURL } from "url"
import { Effect, Schema } from "effect"
import * as Stream from "effect/Stream"
import { Ripgrep } from "../file/ripgrep"
import { MCP } from "../mcp"
import { McpExposure } from "../mcp/exposure"
import { McpSkills } from "../mcp/skills"
import { Session } from "../session/session"
import { SessionID } from "../session/schema"
import { Skill } from "../skill"
import * as Tool from "./tool"
import DESCRIPTION from "./skill.txt"

export const Parameters = Schema.Struct({
  name: Schema.String.annotate({ description: "The name of the skill from available_skills" }),
  file: Schema.optional(Schema.String).annotate({
    description:
      'Only for a skill an MCP server offers (named "<server>:<skill>"): one of the files listed when the skill was loaded, e.g. "references/charts.md". Omit to load the skill itself.',
  }),
})

export const SkillTool = Tool.define(
  "skill",
  Effect.gen(function* () {
    const skill = yield* Skill.Service
    const rg = yield* Ripgrep.Service
    const mcp = yield* MCP.Service
    const sessions = yield* Session.Service

    /**
     * Loading a server's skill also exposes that server's tools: the skill is the manual for those
     * tools, and a session that has to find and show the server itself has only been cost a step.
     *
     * A server the session shows only PART of (a facet it showed by hand, or a facet pin) is
     * widened to the whole server. The skill names tools across every facet, and a session that
     * had shown one facet to write a report was left unable to call the gate the write tool told
     * it to run (2026-12-11). Only a server the session HID stays hidden: that is the one choice
     * a load must not undo, and the answer says how to undo it.
     */
    const exposeServer = Effect.fnUntraced(function* (server: string, sessionID: string) {
      const session = yield* sessions.get(SessionID.make(sessionID)).pipe(Effect.orDie)
      const exposure = { ...(session.mcpExposure ?? {}) }
      const current = McpExposure.effective(yield* mcp.pins(), exposure)[server]
      if (current === "all") return "already" as const
      if (current === "none") return "hidden" as const
      yield* sessions.setMcpExposure({
        sessionID: SessionID.make(sessionID),
        mcpExposure: McpExposure.applyShow(exposure, [server]),
      })
      return current === undefined ? ("exposed" as const) : ("widened" as const)
    })

    const loadFromServer = Effect.fnUntraced(function* (
      offered: McpSkills.Info,
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ) {
      const read = yield* mcp
        .readSkill(offered.name, params.file)
        .pipe(Effect.catchTag("McpSkills.ReadError", (error) => Effect.die(new Error(error.message))))

      if (params.file) {
        return {
          title: `Loaded skill file: ${offered.name} ${params.file}`,
          output: [
            `<skill_file name="${offered.name}" file="${params.file}">`,
            read.text.trim(),
            "</skill_file>",
          ].join("\n"),
          metadata: { name: offered.name, dir: read.uri },
        }
      }

      const exposed = yield* exposeServer(offered.server, ctx.sessionID)
      const files = McpSkills.relativeFiles(read.skill)
      return {
        title: `Loaded skill: ${offered.name}`,
        output: [
          `<skill_content name="${offered.name}">`,
          `# Skill: ${offered.name}`,
          "",
          McpSkills.withoutFrontmatter(read.text).trim(),
          "",
          `This skill is served by the MCP server "${offered.server}" (${read.uri}).`,
          ...(files.length > 0
            ? [
                `Relative paths in this skill name the files below. Read one with this tool: skill({ name: "${offered.name}", file: "<path>" }).`,
                "",
                "<skill_files>",
                ...files.map((file) => `<file>${file}</file>`),
                "</skill_files>",
              ]
            : []),
          "",
          {
            exposed: `The tools of "${offered.server}" are now exposed for this session and arrive on your next step.`,
            widened: `This session showed only part of "${offered.server}". All of its tools are now exposed and arrive on your next step.`,
            already: `The tools of "${offered.server}" are already exposed for this session.`,
            hidden: `This session has hidden "${offered.server}", so its tools stay hidden. To use them: mcp({ action: "show", targets: ["${offered.server}"] }).`,
          }[exposed],
          "</skill_content>",
        ].join("\n"),
        metadata: { name: offered.name, dir: read.uri },
      }
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const offered = yield* mcp.skills()
          const fromServer = offered.find((item) => item.name === params.name)

          const info = fromServer
            ? undefined
            : yield* skill.require(params.name).pipe(
                Effect.catchTag("Skill.NotFoundError", (error) =>
                  Effect.die(
                    new Error(
                      `Skill "${error.name}" not found. Available skills: ${[...error.available, ...offered.map((item) => item.name)].toSorted().join(", ") || "none"}`,
                    ),
                  ),
                ),
              )

          yield* ctx.ask({
            permission: "skill",
            patterns: [params.name],
            always: [params.name],
            metadata: {},
          })

          if (fromServer) return yield* loadFromServer(fromServer, params, ctx)
          if (!info) return yield* Effect.die(new Error(`Skill "${params.name}" not found.`))
          if (params.file) {
            return yield* Effect.die(
              new Error(
                `"${params.name}" is a skill on disk, so its files are read with the read tool: ${path.join(path.dirname(info.location), params.file)}`,
              ),
            )
          }

          const dir = path.dirname(info.location)
          const base = pathToFileURL(dir).href
          const limit = 10
          const files = yield* rg.files({ cwd: dir, follow: false, hidden: true, signal: ctx.abort }).pipe(
            Stream.filter((file) => !file.includes("SKILL.md")),
            Stream.map((file) => path.resolve(dir, file)),
            Stream.take(limit),
            Stream.runCollect,
            Effect.map((chunk) => [...chunk].map((file) => `<file>${file}</file>`).join("\n")),
          )

          return {
            title: `Loaded skill: ${info.name}`,
            output: [
              `<skill_content name="${info.name}">`,
              `# Skill: ${info.name}`,
              "",
              info.content.trim(),
              "",
              `Base directory for this skill: ${base}`,
              "Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.",
              "Note: file list is sampled.",
              "",
              "<skill_files>",
              files,
              "</skill_files>",
              "</skill_content>",
            ].join("\n"),
            metadata: {
              name: info.name,
              dir,
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
