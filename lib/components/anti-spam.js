const MAX_TRACKED_USERS = 10000

export default () => {
   const storedUser = new Map()

   const cooldown = 3000
   const maxCount = 4

   return (userId) => {
      const timestampMs = Date.now()
      // Entries keep their original window, so expired records form a prefix.
      // Remove them lazily without a timer or a full-map scan per message.
      for (const [id, record] of storedUser) {
         if (timestampMs < record.expiry) break
         storedUser.delete(id)
      }
      const user = storedUser.get(userId)

      if (!user || timestampMs >= user.expiry) {
         storedUser.set(userId, {
            expiry: timestampMs + cooldown,
            messageCount: 1
         })
         if (storedUser.size > MAX_TRACKED_USERS) storedUser.delete(storedUser.keys().next().value)
         return false
      }

      user.messageCount++

      return user.messageCount > maxCount
   }
}
