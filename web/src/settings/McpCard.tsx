import type { BoatWithStatus } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'
import { CopyField } from './CopyField.tsx'
import { UserKeyCard } from './UserKeyCard.tsx'

const GUIDE = 'https://github.com/pbonrad/tellwind-server#ask-an-ai-about-the-boat'

/** Where an AI assistant connects (Model Context Protocol). */
export const mcpUrl = () => `${window.location.origin}/api/v1/mcp`

export const claudeCodeCommand = (token: string) => `claude mcp add --transport http tellwind ${mcpUrl()} --header "Authorization: Bearer ${token}"`

/** "AI assistants": the address and a personal key for assistants that ask about the boat; read-only. */
export function McpCard({ boat }: { boat: BoatWithStatus }) {
  return (
    <UserKeyCard
      boat={boat}
      kind="mcp"
      title={t('mcp.title')}
      text={t('mcp.text')}
      guide={{ href: GUIDE, label: t('mcp.guide') }}
      ends={t('mcp.endsText')}
      once={t('mcp.newOnce')}
      withToken={(token) => <CopyField label={t('mcp.command')} value={claudeCodeCommand(token)} labelHidden={false} />}
    >
      <CopyField label={t('mcp.address')} value={mcpUrl()} labelHidden={false} />
    </UserKeyCard>
  )
}
