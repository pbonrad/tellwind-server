// web-push 4 ships without types (@types/web-push is for 3): only what notify/push.ts uses.
declare module 'web-push' {
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string }
  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string | Buffer | null,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string }
      TTL?: number
      urgency?: 'very-low' | 'low' | 'normal' | 'high'
      topic?: string
    },
  ): { method: 'POST'; headers: Record<string, string | number>; body: Buffer | null; endpoint: string }
}
