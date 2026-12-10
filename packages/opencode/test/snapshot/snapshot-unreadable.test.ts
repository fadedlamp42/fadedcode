import { afterEach, expect } from "bun:test"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Effect, Layer } from "effect"
import { Snapshot } from "../../src/snapshot"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// revert must only delete a file when the snapshot SAYS the file was absent.
// a snapshot it cannot read (pruned objects, a deleted snapshot repository)
// says nothing, and treating that silence as "absent" deletes real work.

const it = testEffect(Layer.mergeAll(Snapshot.defaultLayer, AppFileSystem.defaultLayer))

afterEach(async () => {
  await disposeAllInstances()
})

const write = (file: string, content: string) => AppFileSystem.Service.use((fs) => fs.writeWithDirs(file, content))
const readText = (file: string) => AppFileSystem.Service.use((fs) => fs.readFileString(file))
const exists = (file: string) => AppFileSystem.Service.use((fs) => fs.existsSafe(file))

const unreadableHash = "0123456789abcdef0123456789abcdef01234567"

it.instance(
  "revert keeps a file when the snapshot cannot be read",
  Effect.gen(function* () {
    const tmp = yield* TestInstance
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.directory}/kept.txt`, "real work")
    expect(yield* snapshot.track()).toBeTruthy()
    yield* snapshot.revert([{ hash: unreadableHash, files: [`${tmp.directory}/kept.txt`] }])
    expect(yield* exists(`${tmp.directory}/kept.txt`)).toBe(true)
    expect(yield* readText(`${tmp.directory}/kept.txt`)).toBe("real work")
  }),
  { git: true },
)

it.instance(
  "revert keeps a batch of files when the snapshot cannot be read",
  Effect.gen(function* () {
    const tmp = yield* TestInstance
    const snapshot = yield* Snapshot.Service
    const files = ["one.txt", "two.txt", "three.txt"].map((name) => `${tmp.directory}/${name}`)
    for (const file of files) yield* write(file, "real work")
    expect(yield* snapshot.track()).toBeTruthy()
    yield* snapshot.revert([{ hash: unreadableHash, files }])
    for (const file of files) expect(yield* exists(file)).toBe(true)
  }),
  { git: true },
)

it.instance(
  "revert still removes a file the snapshot shows was absent",
  Effect.gen(function* () {
    const tmp = yield* TestInstance
    const snapshot = yield* Snapshot.Service
    yield* write(`${tmp.directory}/kept.txt`, "real work")
    const before = yield* snapshot.track()
    yield* write(`${tmp.directory}/new.txt`, "added later")
    const patch = yield* snapshot.patch(before!)
    yield* snapshot.revert([patch])
    expect(yield* exists(`${tmp.directory}/new.txt`)).toBe(false)
    expect(yield* exists(`${tmp.directory}/kept.txt`)).toBe(true)
  }),
  { git: true },
)
