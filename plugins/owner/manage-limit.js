import { manageLimit } from '../partner/manage-limit.js'

export default {
   command: ['setlimit', 'addlimit', 'dellimit'],
   category: 'owner',
   owner: true,
   run: manageLimit
}
