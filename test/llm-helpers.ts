import { MockLanguageModelV2 } from "ai/test";

/** Model giả trả lần lượt các JSON đã cho, để test chạy không cần mạng. */
export function scriptedModel(answers: unknown[]) {
  let i = 0;
  const prompts: string[] = [];
  const model = new MockLanguageModelV2({
    doGenerate: async (opts: any) => {
      prompts.push(JSON.stringify(opts.prompt));
      const a = answers[Math.min(i++, answers.length - 1)];
      return {
        content: [{ type: "text", text: JSON.stringify(a) }],
        finishReason: "stop",
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        warnings: [],
      } as any;
    },
  });
  return { model, prompts, calls: () => i };
}
