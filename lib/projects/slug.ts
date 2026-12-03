// Ensure slug is unique by appending -2, -3, etc. if needed
export async function ensureUniqueSlug(db: FirebaseFirestore.Firestore, slug: string, excludeProjectId?: string): Promise<string> {
  let candidate = slug
  let suffix = 1
  while (true) {
    const existing = await db.collection('projects').where('slug', '==', candidate).limit(1).get()
    if (existing.empty) return candidate
    // If the only match is the project we're updating, the slug is fine
    if (excludeProjectId && existing.docs[0].id === excludeProjectId) return candidate
    suffix++
    candidate = `${slug}-${suffix}`
  }
}
