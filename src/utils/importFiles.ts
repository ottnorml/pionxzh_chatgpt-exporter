import type { ApiConversationWithId } from '../api'

/**
 * Collect conversations from parsed JSON arrays (official exports) or single
 * conversation objects (the exporter's own JSON backups). A large official data
 * export splits them across `conversations-000.json`, `conversations-001.json`
 * and so on, next to other JSON files such as `library_files.json`. Items
 * without a `mapping` are not conversations and are skipped. A conversation
 * found more than once, such as in an older and a newer export, keeps its
 * latest version.
 *
 * The export's zip is not accepted directly on purpose. It is mostly
 * attachments and can run to hundreds of MB, so users pick the JSON files.
 */
export function collectConversations(files: unknown[]): ApiConversationWithId[] {
    const conversations = new Map<string, ApiConversationWithId>()
    for (const data of files) {
        const items = Array.isArray(data) ? data : [data]

        for (const item of items) {
            if (!item || typeof item !== 'object' || Array.isArray(item) || !item.mapping || typeof item.mapping !== 'object' || Array.isArray(item.mapping)) continue

            const id = item.id ?? item.conversation_id
            if (typeof id !== 'string') continue

            const existing = conversations.get(id)
            if (existing && (existing.update_time ?? 0) >= (item.update_time ?? 0)) continue
            conversations.set(id, { ...item, id })
        }
    }
    return [...conversations.values()]
}
