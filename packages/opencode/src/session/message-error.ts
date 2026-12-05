import { Schema } from "effect"
import { NamedError } from "@opencode-ai/core/util/error"

// Carries a message so the UI error card has text to render: like a content
// filter, a max-length stop ends the stream cleanly with nothing thrown.
export const OutputLengthError = NamedError.create("MessageOutputLengthError", { message: Schema.String })

// A provider can end a stream cleanly (no thrown error) while refusing to answer:
// it reports a content filter as the finish reason. This error carries that fact
// out to the UI so a refusal reads as a refusal instead of a silent idle turn.
export const ContentFilterError = NamedError.create("MessageContentFilterError", { message: Schema.String })

export const AuthError = NamedError.create("ProviderAuthError", {
  providerID: Schema.String,
  message: Schema.String,
})

export const Shared = [
  AuthError.EffectSchema,
  NamedError.Unknown.EffectSchema,
  OutputLengthError.EffectSchema,
  ContentFilterError.EffectSchema,
] as const
export const SharedSchema = Schema.Union(Shared)

export * as MessageError from "./message-error"
