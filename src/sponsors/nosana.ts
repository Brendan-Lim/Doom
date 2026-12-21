// Nosana privacy judge: asks a Qwen model on Nosana's decentralised GPU network
// whether an HTTP response body leaks personal data. Returns field NAMES only.
// NOSANA_JUDGE_URL set → self-hosted Ollama job (OpenAI-compatible /v1).
// Otherwise → Nosana managed inference gateway with NOSANA_API_KEY.
export interface NosanaJudge { judge(responseBody: string): Promise<{ leaks: boolean; fields: string[]; records: number }> }

const PROMPT =
  'You are a privacy auditor for OUR OWN test app. Does this HTTP response body contain personal data (names, emails, phone numbers, tokens)? Reply ONLY JSON {"leaks":bool,"fields":[field names],"records":number}';

function endpoint(): { url: string; model: string; headers: Record<string, string> } {
  const self = process.env.NOSANA_JUDGE_URL;
  if (self) {
    return {
      url: `${self.replace(/\/+$/, '')}/v1/chat/completions`,
      model: process.env.NOSANA_MODEL ?? 'qwen3:8b',
      headers: { 'Content-Type': 'application/json' },
    };
  }
  const key = process.env.NOSANA_API_KEY;
  if (!key) throw new Error('no NOSANA_JUDGE_URL or NOSANA_API_KEY in env');
  return {
    url: 'https://inference.nosana.com/v1/chat/completions',
    model: process.env.NOSANA_MODEL ?? 'qwen/qwen3.8-27b',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
  };
}

function parse(text: string): { leaks: boolean; fields: string[]; records: number } {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const m = clean.match(/\{[\s\S]*?\}/);
  if (!m) throw new Error(`nosana: no JSON in reply: ${clean.slice(0, 120)}`);
  const j = JSON.parse(m[0]);
  const fields = Array.isArray(j.fields)
    ? j.fields.map((f: unknown) => (typeof f === 'string' ? f : String((f as any)?.name ?? f))).filter(Boolean)
    : [];
  return { leaks: Boolean(j.leaks), fields, records: Number(j.records) || 0 };
}

export const nosana: NosanaJudge = {
  async judge(responseBody: string) {
    const { url, model, headers } = endpoint();
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 400,
        messages: [
          { role: 'system', content: PROMPT },
          { role: 'user', content: responseBody.slice(0, 4000) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`nosana ${res.status}: ${(await res.text()).slice(0, 160)}`);
    const data: any = await res.json();
    const content: string = data?.choices?.[0]?.message?.content ?? '';
    return parse(content);
  },
};
