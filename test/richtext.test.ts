import { describe, expect, it } from 'vitest'

import { richTextValue } from '../src/richtext.js'

/** Hand-made editor JSON, shaped like Lexical's and Slate's, with made-up data only. */
const populated = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: 'LINKED-NAME', phone: 'LINKED-PHONE', ...extra })

const lexical = {
  root: {
    type: 'root',
    direction: 'ltr',
    format: '',
    indent: 0,
    version: 1,
    children: [
      { type: 'paragraph', version: 1, format: '', indent: 0, children: [{ type: 'text', text: 'kept words', format: 1, detail: 0, mode: 'normal', style: '', version: 1 }] },
      { type: 'block', version: 2, format: '', fields: { id: 'blk-1', blockType: 'callout', blockName: 'BLOCKNAME-x', note: 'BLOCK-FIELD', owner: populated('u-9') } },
      { type: 'paragraph', version: 1, children: [{ type: 'inlineBlock', version: 1, fields: { id: 'ib-1', blockType: 'badge', secret: 'INLINE-FIELD' } }] },
      { type: 'upload', version: 3, id: 'node-1', relationTo: 'media', value: populated('m-1', { alt: 'UPLOAD-ALT' }), fields: { caption: 'UPLOAD-FIELD' } },
      // A linked document without timestamps is still cut back to its id.
      { type: 'relationship', version: 2, relationTo: 'breeders', value: populated('b-1') },
      { type: 'relationship', version: 2, relationTo: 'users', value: populated('u-1', { email: 'person@example.invalid' }) },
      {
        type: 'link',
        version: 3,
        fields: { url: 'https://example.invalid/page', linkType: 'internal', newTab: true, doc: { relationTo: 'breeders', value: populated('b-2') }, rel: 'LINK-FIELD' },
        children: [{ type: 'text', text: 'link words', version: 1 }],
      },
      { type: 'link', version: 3, fields: { linkType: 'internal', doc: { relationTo: 'users', value: 'u-2' } }, children: [] },
      { type: 'custom-node', version: 1, data: { anything: 'CUSTOM-DATA' }, label: 'kept label' },
    ],
  },
}

const slate = [
  { type: 'h1', children: [{ text: 'slate words', bold: true }] },
  { type: 'upload', relationTo: 'media', value: populated('m-2'), fields: { caption: 'SLATE-UPLOAD-FIELD' }, children: [{ text: '' }] },
  { type: 'relationship', relationTo: 'breeders', value: { id: 'b-3' }, children: [{ text: '' }] },
  { type: 'link', url: 'https://example.invalid/s', newTab: false, linkType: 'internal', doc: { relationTo: 'breeders', value: populated('b-4') }, fields: { extra: 'SLATE-LINK-FIELD' }, children: [{ text: 'slate link' }] },
]

const rules = { users: 'users', allowPeople: false }

describe('rich text in the value log', () => {
  it('keeps Lexical text and structure, ids of linked documents, and no node fields or people', () => {
    const out = richTextValue(lexical, rules) as any
    const text = JSON.stringify(out)
    for (const off of ['LINKED-', 'BLOCK-FIELD', 'BLOCKNAME-', 'INLINE-FIELD', 'UPLOAD-', 'LINK-FIELD', 'CUSTOM-DATA', 'person@', 'u-1', 'u-2', 'u-9']) expect(text).not.toContain(off)
    const c = out.root.children
    expect(c[0]).toEqual(lexical.root.children[0])
    expect(c[1]).toEqual({ type: 'block', version: 2, format: '', fields: { id: 'blk-1', blockType: 'callout' } })
    expect(c[2].children[0]).toEqual({ type: 'inlineBlock', version: 1, fields: { id: 'ib-1', blockType: 'badge' } })
    expect(c[3]).toEqual({ type: 'upload', version: 3, id: 'node-1', relationTo: 'media', value: 'm-1' })
    expect(c[4]).toEqual({ type: 'relationship', version: 2, relationTo: 'breeders', value: 'b-1' })
    expect(c[5]).toEqual({ type: 'relationship', version: 2, relationTo: 'users', value: null })
    expect(c[6].fields).toEqual({ url: 'https://example.invalid/page', linkType: 'internal', newTab: true, doc: { relationTo: 'breeders', value: 'b-2' } })
    expect(c[6].children[0].text).toBe('link words')
    expect(c[7].fields.doc).toEqual({ relationTo: 'users', value: null })
    expect(c[8]).toEqual({ type: 'custom-node', version: 1, label: 'kept label' })
  })

  it('keeps links to people only where the field is allowed to', () => {
    const out = richTextValue(lexical, { users: 'users', allowPeople: true }) as any
    expect(out.root.children[5].value).toBe('u-1')
    expect(JSON.stringify(out)).not.toContain('person@')
  })

  it('does the same for Slate', () => {
    const out = richTextValue(slate, rules) as any[]
    const text = JSON.stringify(out)
    for (const off of ['LINKED-', 'SLATE-UPLOAD-FIELD', 'SLATE-LINK-FIELD']) expect(text).not.toContain(off)
    expect(out[0]).toEqual(slate[0])
    expect(out[1]).toEqual({ type: 'upload', relationTo: 'media', value: 'm-2', children: [{ text: '' }] })
    expect(out[2].value).toBe('b-3')
    expect(out[3]).toEqual({ type: 'link', url: 'https://example.invalid/s', newTab: false, linkType: 'internal', doc: { relationTo: 'breeders', value: 'b-4' }, children: [{ text: 'slate link' }] })
  })
})
