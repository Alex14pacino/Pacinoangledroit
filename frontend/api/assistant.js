// Serverless assistant (Vercel function) — turns a free-text request, in French or English,
// into a shortlist of exercise ids from the catalogue. It runs server-side so the LLM key
// never reaches the browser. Called from the exercise picker; see src/sheets.jsx.
//
// Key: read from the environment, never hard-coded. OpenRouter is the provider the project
// uses, but the ANTHROPIC_API_KEY name is accepted too so an existing var keeps working.
// Model: a cheap, fast Claude via OpenRouter; override with ASSISTANT_MODEL if needed.
import { EXDB } from '../src/lib/exercises-data.js'

const KEY = process.env.OPENROUTER_API_KEY || process.env.ANTHROPIC_API_KEY || ''
const MODEL = process.env.ASSISTANT_MODEL || 'anthropic/claude-haiku-5.5'
const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'

// Built once per cold start: one line per exercise, id|name|bodypart|group|equipment. The
// names are English (the dataset's language) — matching them to a French request is exactly
// the job we hand to the model.
const CATALOG = EXDB.map(e => `${e.id}|${e.n}|${e.bp}|${e.tg}|${e.eq}`).join('\n')

const SYSTEM = `Tu aides un utilisateur à trouver des exercices de musculation dans un catalogue fixe.
Chaque ligne du catalogue : id|nom|partie_du_corps|groupe|matériel (les noms sont en anglais).
L'utilisateur décrit en français ou en anglais l'exercice ou le type d'exercices qu'il cherche
(ex. « élévation latérale à la poulie », « exercice de dos avec haltères »).
Réponds UNIQUEMENT par un objet JSON de la forme {"ids":["0001","0002"]} : les id du catalogue
qui correspondent, du plus pertinent au moins pertinent, 20 maximum. Aucun autre texte.
Si rien ne correspond, réponds {"ids":[]}.

Catalogue :
${CATALOG}`

// Pull the JSON object out of the model's reply even if it wraps it in prose or code fences.
function parseIds(text) {
  if (!text) return []
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a < 0 || b < a) return []
  try {
    const obj = JSON.parse(text.slice(a, b + 1))
    return Array.isArray(obj.ids) ? obj.ids.filter(x => typeof x === 'string') : []
  } catch { return [] }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return }
  if (!KEY) { res.status(500).json({ error: 'missing_key' }); return }

  let body = req.body
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
  const query = (body && body.query ? String(body.query) : '').trim().slice(0, 500)
  if (!query) { res.status(400).json({ error: 'empty_query' }); return }

  try {
    const r = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
        'X-Title': 'PacinAngle',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 1200,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: query },
        ],
      }),
    })
    if (!r.ok) {
      const detail = (await r.text().catch(() => '')).slice(0, 300)
      res.status(502).json({ error: 'upstream', status: r.status, detail })
      return
    }
    const data = await r.json()
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content : ''
    const ids = parseIds(typeof content === 'string' ? content : '').slice(0, 20)
    res.status(200).json({ ids })
  } catch (e) {
    res.status(500).json({ error: 'server', detail: String(e).slice(0, 200) })
  }
}
