/**
 * Rich text for the value log (Lexical and Slate shapes alike), built by copying only what may be logged: the text
 * and its structure, never data pulled in from another document or a node's own custom fields.
 *
 * - Any key holding a primitive (text, type, format, version, a mark) is kept, and `root` and `children` are walked.
 * - Any other object or list under a node is left out, apart from these:
 *   - `value` beside `relationTo` (upload and relationship nodes) becomes the linked id, whatever its shape.
 *   - A link's `doc` becomes `{ relationTo, value: id }`.
 *   - `fields` of a block or inline block keeps only `id` and `blockType`; of a link, only `url`, `linkType`,
 *     `newTab` and `doc`; of anything else (an upload's custom fields), nothing.
 * - A link to the people collection keeps no id unless the field is allowed to link to people.
 */

type Obj = Record<string, unknown>
const isObject = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isId = (v: unknown): v is string | number => typeof v === 'string' || typeof v === 'number'
const isPrimitive = (v: unknown) => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

export type RichTextRules = { users: string; allowPeople: boolean }

function linkedId(relationTo: unknown, value: unknown, rules: RichTextRules): string | number | null {
  if (relationTo === rules.users && !rules.allowPeople) return null
  if (isId(value)) return value
  return isObject(value) && isId(value.id) ? value.id : null
}

function doc(v: unknown, rules: RichTextRules): Obj | null {
  if (!isObject(v) || typeof v.relationTo !== 'string') return null
  return { relationTo: v.relationTo, value: linkedId(v.relationTo, v.value, rules) }
}

function fieldsOf(type: unknown, fields: Obj, rules: RichTextRules): Obj | undefined {
  if (type === 'block' || type === 'inlineBlock') {
    const out: Obj = {}
    for (const k of ['id', 'blockType']) if (isId(fields[k])) out[k] = fields[k]
    return out
  }
  if (type === 'link' || type === 'autolink') {
    const out: Obj = {}
    if (typeof fields.url === 'string') out.url = fields.url
    if (typeof fields.linkType === 'string') out.linkType = fields.linkType
    if (typeof fields.newTab === 'boolean') out.newTab = fields.newTab
    if ('doc' in fields) out.doc = doc(fields.doc, rules)
    return out
  }
  return undefined
}

export function richTextValue(v: unknown, rules: RichTextRules): unknown {
  if (Array.isArray(v)) return v.map((x) => richTextValue(x, rules))
  if (!isObject(v)) return isPrimitive(v) ? v : null
  const out: Obj = {}
  for (const [k, inner] of Object.entries(v)) {
    if (k === 'root' || k === 'children') out[k] = richTextValue(inner, rules)
    else if (k === 'value' && 'relationTo' in v) out.value = linkedId(v.relationTo, inner, rules)
    else if (k === 'doc' && (v.type === 'link' || v.type === 'autolink')) out.doc = doc(inner, rules)
    else if (k === 'fields' && isObject(inner)) {
      const kept = fieldsOf(v.type, inner, rules)
      // A Slate link keeps its link keys on the node, so its custom `fields` leave nothing.
      if (kept && !(v.type !== 'block' && v.type !== 'inlineBlock' && Object.keys(kept).length === 0)) out.fields = kept
    } else if (isPrimitive(inner)) out[k] = inner
  }
  return out
}
