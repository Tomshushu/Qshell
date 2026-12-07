import { describe, it, expect, beforeEach } from 'vitest'
import {
  clearSecretVaultMemory,
  getSecret,
  setSecret,
  deleteSecret,
  migrateLegacyLocalStorageSecrets,
  VAULT_KEY_GITEE_TOKEN,
  VAULT_KEY_GITHUB_TOKEN,
  VAULT_KEY_MASTER_PASSWORD,
  VAULT_KEY_SUPABASE_ANON_KEY,
  VAULT_KEY_SUPABASE_SESSION,
  VAULT_KEY_AI_SETTINGS_API_KEY,
  aiProviderVaultKey,
} from '@/lib/secret-vault'

describe('Secret Vault & Legacy Plaintext Migration', () => {
  beforeEach(() => {
    clearSecretVaultMemory()
    localStorage.clear()
  })

  it('stores, reads, and deletes secrets in memory without writing to localStorage', () => {
    setSecret(VAULT_KEY_GITEE_TOKEN, 'gitee-pat-abc')
    expect(getSecret(VAULT_KEY_GITEE_TOKEN)).toBe('gitee-pat-abc')
    expect(localStorage.length).toBe(0)

    deleteSecret(VAULT_KEY_GITEE_TOKEN)
    expect(getSecret(VAULT_KEY_GITEE_TOKEN)).toBe('')
  })

  it('hydrates AI provider API keys cleanly on cold start when sanitized localStorage already exists', async () => {
    localStorage.setItem(
      'qshell_ai_settings_v1',
      JSON.stringify({ provider: 'openai', apiKey: '', model: 'gpt-4o' }),
    )
    localStorage.setItem(
      'qshell_ai_configured_providers_v1',
      JSON.stringify([
        {
          id: 'prov_openai_1',
          provider: 'openai',
          name: 'OpenAI',
          protocol: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
          model: 'gpt-4o',
          isEnabled: true,
        },
      ]),
    )

    const { useAIStore } = await import('@/store/ai-store')
    setSecret(VAULT_KEY_AI_SETTINGS_API_KEY, 'sk-restored-from-vault')
    setSecret(aiProviderVaultKey('prov_openai_1'), 'sk-restored-from-vault')

    useAIStore.getState().hydrateFromVault()

    expect(useAIStore.getState().settings.apiKey).toBe('sk-restored-from-vault')
    expect(useAIStore.getState().configuredProviders[0]?.apiKey).toBe('sk-restored-from-vault')
    expect(
      JSON.parse(localStorage.getItem('qshell_ai_configured_providers_v1') || '[]')[0]?.apiKey,
    ).toBe('')
  })

  it('migrates and scrubs legacy plaintext localStorage secrets including AI API keys', () => {
    localStorage.setItem('qshell_gitee_sync_token', 'old-gitee')
    localStorage.setItem('qshell_github_sync_token', 'old-github')
    localStorage.setItem('qshell_sync_master_password', 'old-master')
    localStorage.setItem('qshell_custom_supabase_anon_key', 'old-anon')
    localStorage.setItem('qshell_supabase_auth_token', '{"access_token":"jwt"}')
    localStorage.setItem(
      'qshell_ai_settings_v1',
      JSON.stringify({ provider: 'openai', apiKey: 'sk-settings', model: 'gpt-4o' }),
    )
    localStorage.setItem(
      'qshell_ai_configured_providers_v1',
      JSON.stringify([
        { id: 'prov_1', provider: 'openai', apiKey: 'sk-prov-1', model: 'gpt-4o' },
      ]),
    )

    const migrated = migrateLegacyLocalStorageSecrets()

    expect(migrated[VAULT_KEY_GITEE_TOKEN]).toBe('old-gitee')
    expect(migrated[VAULT_KEY_GITHUB_TOKEN]).toBe('old-github')
    expect(migrated[VAULT_KEY_MASTER_PASSWORD]).toBe('old-master')
    expect(migrated[VAULT_KEY_SUPABASE_ANON_KEY]).toBe('old-anon')
    expect(migrated[VAULT_KEY_SUPABASE_SESSION]).toBe('{"access_token":"jwt"}')
    expect(migrated[VAULT_KEY_AI_SETTINGS_API_KEY]).toBe('sk-settings')
    expect(migrated[aiProviderVaultKey('prov_1')]).toBe('sk-prov-1')

    expect(localStorage.getItem('qshell_gitee_sync_token')).toBeNull()
    expect(localStorage.getItem('qshell_github_sync_token')).toBeNull()
    expect(localStorage.getItem('qshell_sync_master_password')).toBeNull()
    expect(localStorage.getItem('qshell_custom_supabase_anon_key')).toBeNull()
    expect(localStorage.getItem('qshell_supabase_auth_token')).toBeNull()
    expect(JSON.parse(localStorage.getItem('qshell_ai_settings_v1') || '{}')).toEqual({
      provider: 'openai',
      apiKey: '',
      model: 'gpt-4o',
    })
    expect(
      JSON.parse(localStorage.getItem('qshell_ai_configured_providers_v1') || '[]'),
    ).toEqual([{ id: 'prov_1', provider: 'openai', apiKey: '', model: 'gpt-4o' }])
  })
})
