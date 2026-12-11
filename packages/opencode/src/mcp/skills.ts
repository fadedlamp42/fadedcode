import { createHash } from "node:crypto"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { Schema } from "effect"
import z from "zod"

/**
 * Agent Skills served by an MCP server: SEP-2640, the `io.modelcontextprotocol/skills` extension.
 *
 * A server that has it answers `skills/list` with one entry per skill (the address of its
 * SKILL.md, the frontmatter, and every file of the skill with a digest and a size), and serves
 * each file through `resources/read` under a `skill://` address. Nothing here reads a file until
 * a session loads the skill: listing costs one request per server and a name and a description
 * per skill.
 *
 * This is the protocol half, free of the MCP service so it can be tested against a bare client.
 * Upstream opencode implements the same extension on the v2 SDK (pull request 66201); this copies
 * its behavior, not its code, and is the piece to drop when the fork next takes upstream.
 */

const ListResult = z.object({
  skills: z.array(
    z.object({
      uri: z.string(),
      frontmatter: z.record(z.string(), z.unknown()),
      resources: z
        .array(z.object({ uri: z.string(), digest: z.string().optional(), size: z.number().optional() }))
        .optional(),
    }),
  ),
  nextCursor: z.string().optional(),
})

const SKILL_FILE = "SKILL.md"

export interface File {
  uri: string
  /** `sha256:<hex>` of the file's bytes, as the server listed it */
  digest?: string
  /** the file's size in bytes, as the server listed it */
  size?: number
}

export interface Info {
  /** `<server>:<name>`, the name a session loads it by */
  name: string
  server: string
  description?: string
  /** the address of its SKILL.md */
  uri: string
  /** every file of the skill the server listed, SKILL.md included */
  files: File[]
}

export class ReadError extends Schema.TaggedErrorClass<ReadError>()("McpSkills.ReadError", {
  message: Schema.String,
}) {}

/** every skill one server offers. rejects when the server does not know the method. */
export async function list(server: string, client: Client, timeout: number): Promise<Info[]> {
  const skills: Info[] = []
  let cursor: string | undefined
  do {
    const page = await client.request({ method: "skills/list", params: cursor ? { cursor } : {} }, ListResult, {
      timeout,
    })
    for (const skill of page.skills) {
      // a skill is loaded by name, so an entry without one cannot be offered
      if (typeof skill.frontmatter.name !== "string" || skill.frontmatter.name.length === 0) continue
      skills.push({
        name: `${server}:${skill.frontmatter.name}`,
        server,
        description: typeof skill.frontmatter.description === "string" ? skill.frontmatter.description : undefined,
        uri: skill.uri,
        files: skill.resources ?? [],
      })
    }
    cursor = page.nextCursor
  } while (cursor)
  return skills
}

/** the address every file of a skill sits under: its SKILL.md address without the filename */
function root(skill: Info) {
  return skill.uri.endsWith(SKILL_FILE) ? skill.uri.slice(0, -SKILL_FILE.length) : skill.uri
}

/** the files beside SKILL.md, as paths relative to the skill (`references/charts.md`) */
export function relativeFiles(skill: Info): string[] {
  const base = root(skill)
  return skill.files
    .filter((file) => file.uri !== skill.uri && file.uri.startsWith(base))
    .map((file) => file.uri.slice(base.length))
    .toSorted()
}

/** the listed file a relative path names; with no path, SKILL.md itself */
export function file(skill: Info, relative?: string): File | undefined {
  if (!relative) return skill.files.find((item) => item.uri === skill.uri) ?? { uri: skill.uri }
  return skill.files.find((item) => item.uri === root(skill) + relative && item.uri !== skill.uri)
}

/**
 * Why the bytes a server served are not the bytes it listed, or undefined when they are. A file
 * listed without a digest or a size has nothing to be held to. Only sha256 is understood; any
 * other algorithm is reported rather than silently trusted.
 */
export function mismatch(listed: File, served: Uint8Array): string | undefined {
  if (listed.size !== undefined && listed.size !== served.byteLength) {
    return `the server listed ${listed.size} bytes and served ${served.byteLength}`
  }
  if (listed.digest === undefined) return undefined
  if (!listed.digest.startsWith("sha256:")) return `the listed digest "${listed.digest}" is not sha256`
  const actual = `sha256:${createHash("sha256").update(served).digest("hex")}`
  if (actual === listed.digest) return undefined
  return `the server listed ${listed.digest} and served ${actual}`
}

/** a markdown file without its leading frontmatter block */
export function withoutFrontmatter(markdown: string) {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, "")
}

export * as McpSkills from "./skills"
