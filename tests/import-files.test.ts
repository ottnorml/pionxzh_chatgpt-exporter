import { describe, expect, it } from 'vitest'
import { collectConversations } from '../src/utils/importFiles'

const conversation = (id: string, update_time = 1) => ({ id, conversation_id: id, title: id, update_time, mapping: {} })

describe('collectConversations', () => {
    it('joins the conversations of a split export', () => {
        const result = collectConversations([[conversation('a'), conversation('b')], [conversation('c')]])

        expect(result.map(c => c.id)).toEqual(['a', 'b', 'c'])
    })

    it('imports a single conversation backup without an array wrapper', () => {
        const backup = {
            ...conversation('a'),
            mapping: { node: { message: { metadata: { attachments: [{ export_path: 'files/file_a/notes.txt' }] } } } },
        }

        expect(collectConversations([backup])).toEqual([backup])
    })

    it('combines official arrays and individual backups and keeps the latest version', () => {
        const result = collectConversations([
            conversation('a', 2),
            [conversation('a', 5), conversation('b')],
            conversation('c'),
            conversation('a', 3),
            conversation('b', 8),
        ])

        expect(result.map(c => [c.id, c.update_time])).toEqual([['a', 5], ['b', 8], ['c', 1]])
    })

    it('accepts conversation_id without id in an individual backup', () => {
        const { id: _, ...withoutId } = conversation('a')

        expect(collectConversations([withoutId]).map(c => c.id)).toEqual(['a'])
    })

    it('rejects invalid standalone objects and non-object mappings', () => {
        expect(collectConversations([
            { id: 'a', mapping: [] },
            { id: 'b', mapping: null },
            { id: 3, mapping: {} },
            { mapping: {} },
            'text',
            42,
            null,
            [[conversation('nested')]],
        ])).toEqual([])
    })

    it('skips files and items that are not conversations', () => {
        const result = collectConversations([
            { name: 'user.json' },
            [{ file_name: 'library item' }],
            null,
            [conversation('a')],
        ])

        expect(result.map(c => c.id)).toEqual(['a'])
    })

    it('keeps the latest version of a conversation found twice', () => {
        const result = collectConversations([[conversation('a', 5)], [conversation('a', 9), conversation('b')], [conversation('a', 7)]])

        expect(result.map(c => [c.id, c.update_time])).toEqual([['a', 9], ['b', 1]])
    })

    it('uses conversation_id when id is missing', () => {
        const { id: _, ...withoutId } = conversation('a')

        expect(collectConversations([[withoutId]]).map(c => c.id)).toEqual(['a'])
    })
})
