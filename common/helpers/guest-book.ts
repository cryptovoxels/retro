import { verifyMessage } from 'ethers'

// Existing signatures depend on these exact bytes.
export function guestMessage(id: number | string, text?: string) {
  return `Sign Guestbook for Parcel ${id}\n\n${text}`
}

export function signed(message: string, wallet: string, signature?: string) {
  if (!signature) return false
  try {
    return verifyMessage(message, signature).toLowerCase() === wallet.toLowerCase()
  } catch {
    return false
  }
}
