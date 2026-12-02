import { describe, expect, it } from 'vitest'
import {
  redactCommandForSession,
  serializeSessionEvent,
  takeRecordingBatch,
} from './session-recording'

describe('session recording', () => {
  it('redacts common inline secrets', () => {
    expect(redactCommandForSession('curl --token abc123 https://user:pass@example.com'))
      .toContain('--token ••••••')
    expect(redactCommandForSession('curl --token abc123 https://user:pass@example.com'))
      .not.toContain('abc123')
    expect(redactCommandForSession('curl --token abc123 https://user:pass@example.com'))
      .not.toContain(':pass@')
  })

  it('serializes versioned relative-time events', () => {
    const event = JSON.parse(serializeSessionEvent(Date.now() - 10, 'command_end', { exitCode: 0 }))
    expect(event.v).toBe(1)
    expect(event.type).toBe('command_end')
    expect(event.atMs).toBeGreaterThanOrEqual(0)
    expect(event.exitCode).toBe(0)
  })

  it('takes bounded recording batches without splitting UTF-16 surrogate pairs', () => {
    const emoji = '🚀' // 2 UTF-16 code units
    const bucket = [`abc${emoji}def`, 'ghi', 'jklmn']

    const first = takeRecordingBatch(bucket, 4)
    expect(first).toBe('abc')
    expect(bucket[0]).toBe(`${emoji}def`)

    const second = takeRecordingBatch(bucket, 5)
    expect(second).toBe(`${emoji}def`)
    expect(bucket).toEqual(['ghi', 'jklmn'])

    const third = takeRecordingBatch(bucket, 10)
    expect(third).toBe('ghijklmn')
    expect(bucket).toEqual([])
  })
})

