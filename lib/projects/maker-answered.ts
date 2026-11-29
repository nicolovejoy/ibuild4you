// When the maker last answered, by chat or by email: the later of the two.
// The turn badge and the automatic reminders read this. Chat notes, Sam's
// welcome-back gap and kickoff keep reading `last_maker_message_at` alone.
export function makerAnsweredAt(p: {
  last_maker_message_at?: string | null
  last_maker_email_at?: string | null
}): string | null {
  const chat = p.last_maker_message_at ?? null
  const email = p.last_maker_email_at ?? null
  if (chat && email) return chat > email ? chat : email
  return chat ?? email
}
