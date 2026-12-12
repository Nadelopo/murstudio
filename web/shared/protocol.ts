import type { CharacterId } from '../../src/core/characters'

export const inviteMs = 90_000
export const leaseMs = 3_000
export const pingMs = 900
export const secretPattern = /^[A-Za-z0-9_-]{43}$/
export const idPattern = /^[A-Za-z0-9_-]{22}$/

export type Peer = 'phone' | 'viewer'
export type Role = 'owner' | Peer
export type Description = { type: 'offer' | 'answer'; sdp: string }
export type Pending = { id: string; phrase: string }
export const problems = ['invalid', 'expired', 'busy', 'replaced', 'denied', 'revoked',
  'stopped', 'offline', 'capacity', 'unavailable'] as const
export type Problem = typeof problems[number]

export type Entry =
  | { type: 'create'; character: CharacterId }
  | { type: 'owner' | 'join' | 'resume' | 'retire'; scene: string; key: string }
  | { type: 'viewer'; scene: string; key: string; binding: string }

export type Action =
  | { type: 'set'; character: CharacterId }
  | { type: 'invite' | 'rotate' | 'delete' | 'stop' | 'retry' }
  | { type: 'decide'; role: Peer; id: string; accept: boolean }
  | { type: 'revoke'; role: Peer }
  | { type: 'lease'; session: string; nonce: number }
  | { type: 'signal'; session: string; description: Description }
  | { type: 'status'; session: string; connected: boolean }

export type Request = Entry | Action

export type Overview = {
  type: 'state'
  character: CharacterId
  bound: boolean
  hasLink: boolean
  resumable: boolean
  failed: boolean
  viewer: boolean
  phone: boolean
  connected: boolean
  pendingViewer: Pending | null
  pendingPhone: Pending | null
}

export type Notice =
  | { type: 'withdrawn' }
  | { type: 'pulse' }
  | { type: 'created'; scene: string; ownerKey: string; viewerKey: string }
  | { type: 'invite'; key: string; ttl: number }
  | { type: 'rotated'; viewerKey: string }
  | { type: 'pending'; phrase: string }
  | { type: 'approved'; recovery?: string }
  | { type: 'pair'; session: string | null; character: CharacterId }
  | { type: 'lease'; session: string; nonce: number }
  | { type: 'signal'; session: string; description: Description }
  | { type: 'error'; code: Problem }
  | Overview
