import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import z from "zod"

// a real MCP server over stdio that offers skills the way SEP-2640 describes: `skills/list`
// answers with each skill's address, frontmatter and files (digest and size), and every file is
// read through `resources/read`. test/mcp/skills.test.ts runs it as a local server.
//
//   SKILLS_FIXTURE_MODE      ok (default) | tampered | no-extension
//   SKILLS_FIXTURE_DIE_FILE  once this path exists, the next `skills/list` ends the process
//   SKILLS_FIXTURE_EDIT_FILE once this path exists, references/notes.md has new text (listed and served),
//                            as when a skill file is edited while a client stays connected
//
// tampered: SKILL.md is served with one character changed, so its size still matches the list
// and only the digest can tell.
// no-extension: `skills/list` is not handled, so the server answers "method not found".

const mode = process.env.SKILLS_FIXTURE_MODE ?? "ok"

// non-ascii on purpose: a size is counted in bytes, not characters
const files: Record<string, string> = {
  "skill://demo/SKILL.md": [
    "---",
    "name: demo",
    "description: A demo skill served over MCP.",
    "---",
    "",
    "# Demo",
    "",
    "Call the ping tool. The café notes are in references/notes.md.",
    "",
  ].join("\n"),
  "skill://demo/references/notes.md": "# Notes\n\nPing answers pong ✓\n",
  "skill://second/SKILL.md": "---\nname: second\ndescription: A second skill, on the second page.\n---\n\n# Second\n",
}

/** a file's text as it is right now */
function current(uri: string) {
  const edited = process.env.SKILLS_FIXTURE_EDIT_FILE && existsSync(process.env.SKILLS_FIXTURE_EDIT_FILE)
  if (edited && uri === "skill://demo/references/notes.md") return "# Notes\n\nPing answers pong, and these notes were edited.\n"
  return files[uri]
}

const listed = (uri: string) => ({
  uri,
  digest: `sha256:${createHash("sha256").update(current(uri)).digest("hex")}`,
  size: Buffer.byteLength(current(uri)),
})

const server = new Server({ name: "skills-fixture", version: "1.0.0" }, { capabilities: { tools: {}, resources: {} } })

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: "ping", description: "answers pong", inputSchema: { type: "object", properties: {} } }],
}))
server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: "text", text: "pong" }] }))

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const text = current(request.params.uri)
  if (text === undefined) throw new Error(`no such resource: ${request.params.uri}`)
  const tampered = mode === "tampered" && request.params.uri === "skill://demo/SKILL.md"
  return {
    contents: [{ uri: request.params.uri, mimeType: "text/markdown", text: tampered ? text.replace("# Demo", "# Dem0") : text }],
  }
})

if (mode !== "no-extension") {
  server.setRequestHandler(
    z.object({ method: z.literal("skills/list"), params: z.object({ cursor: z.string().optional() }).optional() }),
    async (request) => {
      if (process.env.SKILLS_FIXTURE_DIE_FILE && existsSync(process.env.SKILLS_FIXTURE_DIE_FILE)) process.exit(0)
      // two pages, so a client that stops at the first one is caught
      if (request.params?.cursor === "page-2") {
        return {
          skills: [
            {
              uri: "skill://second/SKILL.md",
              frontmatter: { name: "second", description: "A second skill, on the second page." },
              resources: [listed("skill://second/SKILL.md")],
            },
          ],
        }
      }
      return {
        skills: [
          {
            uri: "skill://demo/SKILL.md",
            frontmatter: { name: "demo", description: "A demo skill served over MCP." },
            resources: [listed("skill://demo/SKILL.md"), listed("skill://demo/references/notes.md")],
          },
        ],
        nextCursor: "page-2",
      }
    },
  )
}

await server.connect(new StdioServerTransport())
