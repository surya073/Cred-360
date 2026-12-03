// CRED 360 User Guide content.
//
// Each section is { id, title, summary, blocks }. `id` is used for the URL (?section=<id>) and the
// table of contents, so keep it stable once published. Add a new section by appending an object;
// UserGuide.jsx renders it automatically (give it an icon in SECTION_ICONS there if you like).
//
// Block types (see UserGuide.jsx -> Block):
//   { type: 'p',       text }                               paragraph
//   { type: 'h3',      text }                               sub-heading
//   { type: 'steps',   title?, items: [text] }              numbered steps
//   { type: 'list',    title?, items: [text] }              bullet list
//   { type: 'callout', variant: 'tip' | 'security' | 'note' | 'warning', title?, text }
//   { type: 'table',   caption?, head: [..], rows: [[..]] }
//   { type: 'faq',     items: [{ q, a }] }
//   { type: 'flow',    label, nodes: [{ icon, title, text }] }  simple left-to-right illustration
//   { type: 'diagram', name: 'externalShare' }               custom illustration
//   { type: 'roleMatrix' }                                    role / permission table from ROLE_MATRIX
//
// Text supports **bold** for on-screen labels (buttons, tabs, menu items).

// Mirrors functions/shared-utils/roles.js. Keep in sync when the server matrix changes.
export const ROLE_MATRIX = {
  roles: ['Admin', 'Team Lead', 'Employee', 'Intern'],
  descriptions: {
    'Admin':     'Full control of the workspace: users, roles, teams, sharing and audit logs.',
    'Team Lead': 'Runs teams: creates teams, invites Employees and Interns, shares internally and externally.',
    'Employee':  'Day-to-day user: manages their own vault and shares with colleagues and teams.',
    'Intern':    'Limited access: keeps their own vault and receives shares, cannot share onward.',
  },
  permissions: [
    { key: 'passwords.create',         group: 'Passwords',     label: 'Create passwords' },
    { key: 'passwords.share',          group: 'Passwords',     label: 'Share with users & teams' },
    { key: 'passwords.share_external', group: 'Passwords',     label: 'Share externally' },
    { key: 'folders.create',           group: 'Folders',       label: 'Create folders' },
    { key: 'folders.share',            group: 'Folders',       label: 'Share folders' },
    { key: 'teams.create',             group: 'Teams',         label: 'Create teams' },
    { key: 'teams.manage_all',         group: 'Teams',         label: 'Manage every team' },
    { key: 'users.invite',             group: 'Users',         label: 'Invite users' },
    { key: 'users.edit',               group: 'Users',         label: 'Edit users' },
    { key: 'users.roles',              group: 'Users',         label: 'Change roles' },
    { key: 'users.disable',            group: 'Users',         label: 'Enable / disable users' },
    { key: 'users.delete',             group: 'Users',         label: 'Delete users' },
    { key: 'logs.org',                 group: 'Audit',         label: 'View organisation logs' },
    { key: 'shares.manage_all',        group: 'Audit',         label: 'Revoke anyone\'s shares' },
    { key: 'chat.use',                 group: 'Collaboration', label: 'Use team chat' },
  ],
  grants: {
    'Admin':     'ALL',
    'Team Lead': ['passwords.create', 'passwords.share', 'passwords.share_external', 'folders.create', 'folders.share', 'teams.create', 'users.invite', 'chat.use'],
    'Employee':  ['passwords.create', 'passwords.share', 'passwords.share_external', 'folders.create', 'folders.share', 'chat.use'],
    'Intern':    ['passwords.create', 'folders.create', 'chat.use'],
  },
};

export const GUIDE_SECTIONS = [
  // 1 ────────────────────────────────────────────────────────────────────────
  {
    id: 'introduction',
    title: 'Introduction to CRED 360',
    summary: 'What CRED 360 is and how it is organised.',
    blocks: [
      { type: 'p', text: 'CRED 360 is your team\'s secure password workspace. It keeps credentials in one encrypted vault, lets you organise them into folders and categories, and share them with colleagues, whole teams, or people outside your organisation, always with clear permissions and an expiry.' },
      { type: 'list', title: 'What you can do', items: [
        'Store passwords, usernames, URLs and notes in your own vault.',
        'Organise them with **Folders** (including sub-folders) and colour-coded **Categories**.',
        'Share a password or a whole folder with users or teams, choosing View, Edit or Delete rights and how long access lasts.',
        'Send a passphrase-protected, expiring link to someone outside the workspace.',
        'See and revoke everything you have shared from **Share Manager**.',
        'Talk with your team in each team\'s **Group Chat**.',
        'Review who did what in **Activity Logs** and stay informed through **Notifications**.',
      ] },
      { type: 'h3', text: 'Finding your way around' },
      { type: 'p', text: 'The left sidebar holds the main screens: **Dashboard**, **Folders**, **Passwords**, **Categories**, **Share Manager**, **External Users**, **Activity Logs**, **Users** and **Teams**, plus **Settings** under Account. The **New password** button at the top of the sidebar opens the Add Password form from anywhere.' },
      { type: 'p', text: 'The top bar has a search field (press **Ctrl+K**, or **Cmd+K** on a Mac) that finds passwords, folders, teams and users, a light/dark theme switch, and the notification bell.' },
      { type: 'callout', variant: 'note', text: 'What you can see and do depends on your role (Admin, Team Lead, Employee or Intern). See "Understanding user roles" for the full list.' },
    ],
  },

  // 2 ────────────────────────────────────────────────────────────────────────
  {
    id: 'signing-in',
    title: 'Signing in and account access',
    summary: 'Getting your account, signing in and changing your password.',
    blocks: [
      { type: 'h3', text: 'Getting an account' },
      { type: 'p', text: 'Accounts are created by invitation. An Admin or Team Lead invites you from the **Users** screen, and you receive an e-mail with a link to set your password and sign in.' },
      { type: 'steps', title: 'Signing in', items: [
        'Open the CRED 360 address your organisation gave you.',
        'On the **Welcome back** screen, enter your work e-mail and password in the sign-in form.',
        'After signing in you land on your **Dashboard**.',
      ] },
      { type: 'p', text: 'Sign-in is handled by Zoho Catalyst Authentication. If your session has ended, CRED 360 shows the sign-in screen again.' },
      { type: 'h3', text: 'Changing your password' },
      { type: 'steps', items: [
        'Open **Settings** and choose **Security**.',
        'Next to **Change password**, click **Send reset link**.',
        'Follow the link in the e-mail to choose a new password.',
      ] },
      { type: 'h3', text: 'Your profile' },
      { type: 'p', text: 'In **Settings > Profile** you can change your **Display name** (shown to teammates in shares, teams and chat) and upload a **Profile photo** (JPG, PNG, WEBP or GIF up to 5 MB, which you can crop). Your e-mail address and role cannot be changed here; your role is assigned by an administrator.' },
      { type: 'p', text: 'In **Settings > Appearance** you can choose the mode (light or dark), colour theme and font, and in **Settings > Region & Time** you can pick your time zone so dates and expiry times show in your local time.' },
      { type: 'callout', variant: 'tip', text: 'Use your work e-mail address exactly as it was invited. Addresses that contain a plus sign (for example name+tag@company.com) are not accepted.' },
    ],
  },

  // 3 ────────────────────────────────────────────────────────────────────────
  {
    id: 'dashboard',
    title: 'Dashboard overview',
    summary: 'Your vault at a glance.',
    blocks: [
      { type: 'p', text: '**My Dashboard** is the first screen after sign-in. It summarises your vault and the sharing around it.' },
      { type: 'list', items: [
        '**Summary cards** show totals such as passwords, folders, shares and teams.',
        '**Vault Health** gives a **Health Score** out of 100 and breaks your passwords down into Strong, Moderate and Weak.',
        '**Security recommendations** point out things that need action, such as shares past their expiry. When nothing needs attention it reads "Your vault is in good shape".',
        '**Recent Passwords** lists your latest entries; **View All** opens the Passwords screen.',
        'Charts show **Password Activity**, shares **By share type**, and the password count per team.',
      ] },
      { type: 'p', text: 'Use the refresh button to reload the figures, and the add button to create a password straight from the dashboard.' },
      { type: 'callout', variant: 'tip', text: 'A low Health Score usually means weak or reused passwords. Edit them and use **Generate** to create strong replacements.' },
    ],
  },

  // 4 ────────────────────────────────────────────────────────────────────────
  {
    id: 'teams',
    title: 'Creating and managing teams',
    summary: 'Create teams, edit them, activate or deactivate them.',
    blocks: [
      { type: 'p', text: 'Teams group people who work together. A password or folder shared with a team is available to every member, and each team has its own **Group Chat**.' },
      { type: 'steps', title: 'Create a team (Admins and Team Leads)', items: [
        'Open **Teams** from the sidebar.',
        'Click **Create Team**.',
        'Enter a **Team Name** and, optionally, a **Description** ("What does this team do?").',
        'Save. You become the team\'s first member with every team-level permission.',
      ] },
      { type: 'h3', text: 'Working with the team list' },
      { type: 'list', items: [
        'Search teams, sort them (Recently added, Alphabetical, Old to New, New to Old, Active or Inactive teams first) and switch between list and card views.',
        'Use the **Team info** button to see details, **Edit** to rename or change the description, and **Delete** to remove the team. These buttons appear only if you have the matching right.',
        'The status switch activates or deactivates a team (requires the Activate/Deactivate right).',
        'Click a team to open it. Inside you will find the **Members**, **Shared Passwords**, **Shared Folders** and **Group Chat** tabs.',
      ] },
      { type: 'callout', variant: 'note', text: 'Admins can manage every team. Other people can edit, delete or activate/deactivate only the teams where they hold that team-level permission (see the next section).' },
    ],
  },

  // 5 ────────────────────────────────────────────────────────────────────────
  {
    id: 'team-members',
    title: 'Adding and managing team members',
    summary: 'Add people to a team and set their team-level permissions.',
    blocks: [
      { type: 'steps', title: 'Add members', items: [
        'Open **Teams** and click the team.',
        'On the **Members** tab, click **Add Member** (shown to Admins and to members who hold the Add Member right).',
        'Type in **Select Users** to find people and pick one or more.',
        'Under **Permissions for selected users**, switch on the team-level rights they should have.',
        'Click **Add Member(s)**.',
      ] },
      { type: 'table', caption: 'Team-level permissions', head: ['Permission', 'What it allows inside this team'], rows: [
        ['Edit', 'Change the team\'s name and description.'],
        ['Delete', 'Delete the team.'],
        ['Activate/Deactivate', 'Switch the team between Active and Inactive.'],
        ['Add Member', 'Add new people to the team.'],
      ] },
      { type: 'p', text: 'Each member card on the **Members** tab shows that person\'s permission chips. Admins can click a chip to turn a permission on or off, and use **Remove member** to take someone out of the team.' },
      { type: 'callout', variant: 'note', text: 'Team-level permissions are separate from your workspace role. They apply only to the one team, and are set per member.' },
      { type: 'callout', variant: 'security', text: 'Removing a member ends their access to everything shared with the team and to its Group Chat straight away. If they are added again later, earlier chat history is not restored.' },
    ],
  },

  // 6 ────────────────────────────────────────────────────────────────────────
  {
    id: 'roles',
    title: 'Understanding user roles',
    summary: 'Exactly what Admins, Team Leads, Employees and Interns can do.',
    blocks: [
      { type: 'p', text: 'Every person has one workspace role. The role decides which actions CRED 360 allows; the server enforces the same rules the screens show. You can always see your own role under **Settings > Security > Account role**, and anyone can view the full matrix on **Users > Roles & permissions**.' },
      { type: 'roleMatrix' },
      { type: 'h3', text: 'Who can assign which roles' },
      { type: 'list', items: [
        '**Admins** can invite people as, or change people to, Admin, Team Lead, Employee or Intern.',
        '**Team Leads** can invite new Employees and Interns.',
        'Employees and Interns cannot invite users.',
      ] },
      { type: 'h3', text: 'Managing users (Admins)' },
      { type: 'p', text: 'On the **Users** screen, the **People** tab lists everyone with their role and status. Admins can **Edit user**, change a role, **Disable** or **Enable** sign-in, view a person\'s analytics, and **Delete User** (which also removes their team memberships). People who have not yet accepted their invitation show **Invitation pending**.' },
      { type: 'steps', title: 'Invite a colleague (Admins and Team Leads)', items: [
        'Open **Users** and click **Invite User**.',
        'Enter **First name**, optional **Last name** and **Work email**.',
        'Choose a **Role** and, optionally, teams to add them to.',
        'Click **Send Invitation**. They will get an e-mail with a link to set a password and sign in.',
      ] },
      { type: 'callout', variant: 'note', text: 'Interns can keep their own vault and receive shares, but cannot share passwords or folders with anyone, inside or outside the workspace.' },
    ],
  },

  // 7 ────────────────────────────────────────────────────────────────────────
  {
    id: 'adding-credentials',
    title: 'Adding credentials, folders and categories',
    summary: 'Save passwords and set up folders and categories.',
    blocks: [
      { type: 'steps', title: 'Add a password', items: [
        'Click **New password** in the sidebar, or open **Passwords** and click **Add Password**.',
        'Enter a **Name** (for example "Gmail account"). This is required.',
        'Optionally choose a **Category** and a **Folder** (or leave **No folder**).',
        'Enter the **Username** (or e-mail) used to sign in.',
        'Type the **Password**, or click **Generate** to create a strong 16-character password. The strength bar shows how strong it is.',
        'Optionally add the **URL**, a **Password Expiry Date** and **Notes**.',
        'Click **Save Password**.',
      ] },
      { type: 'callout', variant: 'tip', text: 'When you set a Password Expiry Date you receive e-mail reminders 7 days and 1 day before it expires, and the password shows an expiry badge.' },
      { type: 'steps', title: 'Create a folder', items: [
        'Open **Folders** and click **New Folder**.',
        'Enter a **Folder Name** (for example "Work Accounts").',
        'Choose a **Parent Folder**, or keep **Root level (no parent)**.',
        'Click **Create Folder**. To nest folders, select a folder and choose **New sub-folder**.',
      ] },
      { type: 'p', text: 'To add a password straight into a folder, select the folder on the **Folders** screen and click **Add Password**.' },
      { type: 'steps', title: 'Create a category', items: [
        'Open **Categories** and click **Add Category**.',
        'Enter a **Category Name** (for example DevOps, Finance or Personal).',
        'Pick a **Color** (check the **Preview**) and click **Save Category**.',
      ] },
      { type: 'p', text: 'Click **Add Defaults** on the Categories screen to create a starter set of common categories in one go.' },
    ],
  },

  // 8 ────────────────────────────────────────────────────────────────────────
  {
    id: 'managing-credentials',
    title: 'Editing and organising credentials',
    summary: 'View, copy, edit, pause, move, export and delete passwords.',
    blocks: [
      { type: 'h3', text: 'Viewing and copying a password' },
      { type: 'p', text: 'Saved passwords are always masked (••••••••). Nothing secret is sent to your browser until you ask for it.' },
      { type: 'flow', label: 'How revealing a password works', nodes: [
        { icon: 'eyeOff', title: 'Masked', text: 'Passwords are hidden in every list.' },
        { icon: 'eye',    title: 'Click the eye', text: 'That one password is fetched from the server.' },
        { icon: 'timer',  title: '30 seconds', text: 'It hides itself again automatically.' },
      ] },
      { type: 'list', items: [
        '**Show**: click the eye icon. The password is fetched from the server and appears in place. It hides itself after 30 seconds, or click the eye again to hide it sooner.',
        '**Copy**: click the copy icon. The password goes to your clipboard and CRED 360 clears the clipboard after 30 seconds (when your browser allows it). If you copy something else in the meantime, it is left alone.',
      ] },
      { type: 'callout', variant: 'security', text: 'When you view or copy a password that someone else shared with you, it is recorded in the Activity Log.' },
      { type: 'h3', text: 'Editing a password' },
      { type: 'steps', items: [
        'Click the **Edit** (pencil) icon on the password.',
        'Change any of the details.',
        'The **Password** field is empty on purpose. Leave it blank to keep the current password, or type (or **Generate**) a new one to replace it.',
        'Click **Save Password**.',
      ] },
      { type: 'h3', text: 'Organising' },
      { type: 'list', items: [
        'The **Passwords** screen has two tabs: **My Passwords** (passwords not in any folder) and **Shared With Me**. Passwords inside folders appear on the **Folders** screen.',
        'Search by name, username, category or URL, sort by **Newest first**, **Oldest first** or **A - Z**, and switch between list and card views.',
        'To move a password into or out of a folder, edit it and change the **Folder**.',
        'The status switch pauses a password. A paused (inactive) password is marked **Inactive**, and existing shares of it are blocked until you switch it back on.',
        'Folders can be renamed with **Edit**, paused with their own switch, and deleted. When a folder is deleted its sub-folders move up one level.',
      ] },
      { type: 'h3', text: 'Exporting to CSV' },
      { type: 'steps', items: [
        'On **Passwords**, click **Export CSV**.',
        'Read the warning: the file contains your passwords in plain text. Confirm to continue.',
        'The file downloads as cred360-passwords-<date>.csv.',
      ] },
      { type: 'callout', variant: 'warning', text: 'Exports are limited to 5 per hour and every export is recorded in the Activity Log. Store the file somewhere safe and delete it as soon as you are done.' },
      { type: 'h3', text: 'Deleting' },
      { type: 'p', text: 'Click the **Delete** (bin) icon and confirm. Deleting cannot be undone.' },
    ],
  },

  // 9 ────────────────────────────────────────────────────────────────────────
  {
    id: 'sharing-internal',
    title: 'Sharing with team members and teams',
    summary: 'Share passwords and folders inside the workspace.',
    blocks: [
      { type: 'flow', label: 'Ways a password can reach colleagues', nodes: [
        { icon: 'user',   title: 'A person', text: 'Share directly with one or more users.' },
        { icon: 'team',   title: 'A team',   text: 'Every current member gets access.' },
        { icon: 'folder', title: 'A folder', text: 'Covers every password inside, including sub-folders.' },
      ] },
      { type: 'steps', title: 'Share a password', items: [
        'On **Passwords**, click the **Share** icon next to the password.',
        'In **Share Password**, choose the **User** or **Team** tab.',
        'Use **Select Users** or **Select Teams** to pick recipients.',
        'Set **Permissions**. View is always included; tick **Edit** and/or **Delete** to allow more.',
        'Choose when access ends in **Access expires in**: 10 minutes, 40 minutes, 1 hour, 1 day, 7 days, **Custom** (a number of minutes) or **Never**.',
        'Click **Share Password**.',
      ] },
      { type: 'steps', title: 'Share a folder', items: [
        'On **Folders**, select the folder and click **Share**.',
        'Choose users or teams, permissions and expiry exactly as for a password.',
        'The permissions apply to every password in the folder, including its sub-folders.',
      ] },
      { type: 'table', caption: 'Share permissions', head: ['Permission', 'Recipient can'], rows: [
        ['View (always on)', 'See the entry, reveal and copy the password.'],
        ['Edit', 'Change the entry\'s details and password.'],
        ['Delete', 'Delete the entry.'],
      ] },
      { type: 'p', text: 'The **Already shared** list inside the share window shows who has access, their permissions, when it expires and whether they have **Viewed** it. Use the bin icon there to revoke a share.' },
      { type: 'h3', text: 'Receiving shares' },
      { type: 'p', text: 'Items shared with you appear on the **Shared With Me** tab of **Passwords** or **Folders** (a red dot on the sidebar item tells you something new arrived). Items you can only read are labelled **View only**. Passwords and folders shared with a team are also listed on that team\'s **Shared Passwords** and **Shared Folders** tabs.' },
      { type: 'callout', variant: 'tip', text: 'Prefer short expiries and View-only access unless the recipient genuinely needs to change the entry.' },
    ],
  },

  // 10 ───────────────────────────────────────────────────────────────────────
  {
    id: 'sharing-external',
    title: 'Sharing with external users',
    summary: 'Secure links for people outside the workspace.',
    blocks: [
      { type: 'p', text: 'You can share a password or a folder you own with someone who does not have a CRED 360 account, such as a client or contractor. They receive a secure link, and they need a separate passphrase to open it.' },
      { type: 'diagram', name: 'externalShare' },
      { type: 'steps', title: 'Share externally', items: [
        'Open the share window for the password (**Share** icon) or folder (**Share** button) and choose the **External** tab.',
        'Add one or more addresses under **Client Emails**, or click a name under **Known external contacts**.',
        'Optionally add a **Description** so the recipient knows what it is for.',
        'Set **Permissions** (View is always on; Edit and Delete are optional).',
        'Choose **Link expires in**: up to 7 days, or **Custom**. **Never** is not available for external links.',
        'Click **Share Password**.',
        'A results window lists each recipient with their own unique passphrase. Copy each passphrase (or use **Copy all**) and send it through a different channel: phone, SMS or chat.',
      ] },
      { type: 'callout', variant: 'security', title: 'The passphrase is shown only once', text: 'The recipient\'s e-mail contains only the secure link, never the passphrase. CRED 360 does not keep the passphrase in readable form, so it is shown to you once, right after sharing. Never send the link and the passphrase in the same message.' },
      { type: 'h3', text: 'Rules that keep external links safe' },
      { type: 'list', items: [
        'Links always expire. The server caps every external link at 30 days, even if a longer custom time is entered.',
        'Sharing the same item with the same e-mail again replaces the old link and passphrase. The old link stops working immediately.',
        'After 5 wrong passphrase attempts the link locks for 15 minutes, and you are notified.',
        'If you pause (deactivate) the password or folder, external recipients can no longer see it. You cannot create a new external share for a paused item.',
        'Revoking the share in **Share Manager** stops the link immediately.',
        'Only the owner of an item can share it externally (Admins cannot share other people’s items externally), and Interns cannot share externally.',
      ] },
      { type: 'callout', variant: 'note', text: 'If the e-mail could not be sent, the results window says so and offers **Copy link** so you can deliver the link yourself. Still send the passphrase separately.' },
      { type: 'h3', text: 'What the recipient sees' },
      { type: 'steps', items: [
        'They open the link from the e-mail and see **Secure Password Access** (or **Secure Folder Access**).',
        'They enter the passphrase you sent them and click **Reveal Password** (or **View Folder Passwords**).',
        'If you allowed it, they can also edit or delete the entry.',
      ] },
      { type: 'p', text: 'You get a notification when an external recipient opens the item.' },
      { type: 'h3', text: 'The External Users screen' },
      { type: 'p', text: '**External Users** lists the outside people you have shared with: their company, domain, number of shares and when you last shared. You can **Add External User** in advance, edit their details and notes, mark favourites (they appear first under Known external contacts), block or unblock a contact, and open their share timeline. Blocked contacts cannot receive new external shares.' },
    ],
  },

  // 11 ───────────────────────────────────────────────────────────────────────
  {
    id: 'share-manager',
    title: 'Managing and revoking shared access',
    summary: 'Review everything you have shared and take access back.',
    blocks: [
      { type: 'p', text: '**Share Manager** lists every share you have created: user, team, external, folder and external folder shares. Summary cards show the **Total Shares** and how many are active or expired.' },
      { type: 'list', items: [
        'Each row shows the **Shared Item**, who it is **Shared With**, the share type, the expiry, and whether it has been **Viewed** or **Not viewed**.',
        'Filter by status (**Active** / **Expired**) and by type.',
        'Shares of a paused item are marked **Item Inactive**.',
      ] },
      { type: 'steps', title: 'Revoke a share', items: [
        'Open **Share Manager**.',
        'Find the share and click **Revoke share** (bin icon).',
        'Confirm with **Revoke Access**. The recipient loses access immediately; an external link stops working at once.',
      ] },
      { type: 'steps', title: 'Clean up expired shares', items: [
        'Click **Clear expired shares**.',
        'Confirm with **Clear expired**. Only shares that have already expired are removed.',
      ] },
      { type: 'callout', variant: 'tip', text: 'You can also revoke from inside a password\'s or folder\'s share window, in the Already shared list.' },
      { type: 'callout', variant: 'note', text: 'Admins can also revoke shares that other people created.' },
    ],
  },

  // 12 ───────────────────────────────────────────────────────────────────────
  {
    id: 'team-chat',
    title: 'Using Quick Chat',
    summary: 'Message one colleague, or your whole team.',
    blocks: [
      { type: 'p', text: 'Open **Quick Chat** in the sidebar. The left side lists your **Direct messages** (one-to-one) and your **Teams**, newest first, with a count of unread messages. Use the search box to find a conversation and click it to open it.' },
      { type: 'steps', title: 'Start a one-to-one conversation', items: [
        'In **Quick Chat**, click **New**.',
        'Search for the person by name or e-mail and click them.',
        'Type your message and press **Enter** to send (**Shift+Enter** starts a new line).',
      ] },
      { type: 'callout', variant: 'security', title: 'Who can read what', text: 'A direct conversation can be read only by the two people in it, and not even Admins can open it. A team conversation can be read by the team’s members, plus Admins for oversight.' },
      { type: 'p', text: 'Team chats are also available inside a team: open **Teams**, click the team and choose the **Group Chat** tab. It is the same conversation as in Quick Chat. On a phone, Quick Chat shows the list first. Tap a conversation to open it and **Conversations** to go back.' },
      { type: 'list', title: 'What you can do', items: [
        'Type a message and press **Enter** to send. Format text with the formatting toolbar or shortcuts: **Ctrl+B** bold, **Ctrl+I** italic, **Ctrl+E** inline code, **Ctrl+Shift+X** strikethrough. Quotes, bulleted and numbered lists and code blocks are also available.',
        'In a team chat, type **@** to mention someone: pick a name from the list (use the arrow keys and **Enter** or **Tab**, or click). They get a notification that opens the chat. **@all** (or **@everyone**) notifies the whole team. Mentions of you are highlighted.',
        'Add emoji, and react to a message with a quick reaction or **More reactions**.',
        'Use the attach button for a **Photo, video or file** (or drag a file onto the chat), a **Poll**, or a **View once** photo that each person can open only a single time.',
        'Open a message\'s options to **Reply**, **Reply in thread**, **Pin message**, **Copy**, **Edit** (your own text messages) or **Delete**.',
        'Delete a message **for me**, or **for everyone** if you sent it (Admins can also delete for everyone).',
        'Open **Message info** to see who has read your message.',
        'Use **Load older messages** to scroll back, and **Jump to latest** to return to the newest message.',
      ] },
      { type: 'callout', variant: 'security', title: 'Chat history and membership', text: 'Someone added to a team sees messages from the moment they joined, not the earlier history. Removing a member ends their access to the chat, and adding them back does not restore the old history.' },
      { type: 'callout', variant: 'warning', text: 'Never paste passwords into chat. Share them with the Share button so access has permissions, an expiry and an audit trail.' },
      { type: 'callout', variant: 'tip', text: 'If the chat shows "Live updates are off — use refresh", click the refresh button to load new messages.' },
    ],
  },

  // 13 ───────────────────────────────────────────────────────────────────────
  {
    id: 'notifications',
    title: 'Notifications',
    summary: 'Stay informed about shares, teams and alerts.',
    blocks: [
      { type: 'p', text: 'The bell in the top bar shows how many notifications you have not read. Click it to open the **Notifications** panel.' },
      { type: 'list', items: [
        'Filter by **All**, **Sharing**, **Teams**, **People** or **Alerts**, and tick **Unread only** to hide what you have already seen.',
        'Click a notification to go to the related screen. Use **Mark as read**, **Mark all as read**, **Dismiss**, or **Clear shown notifications** to tidy up.',
        'Important items are flagged **Needs attention**.',
        'Admins can switch between **For you** and **Organisation** to see activity across the whole workspace.',
      ] },
      { type: 'p', text: 'You are notified, for example, when something is shared with you, when you are added to or removed from a team, when your role changes, when a password or share is about to expire, and when an external recipient opens your link or locks it with wrong passphrases. You are never notified about your own actions.' },
      { type: 'callout', variant: 'tip', text: 'Notifications arrive live. If you suspect you are missing some, click **Refresh** in the panel.' },
    ],
  },

  // 14 ───────────────────────────────────────────────────────────────────────
  {
    id: 'security-best-practices',
    title: 'Security best practices',
    summary: 'Habits that keep your vault and your team safe.',
    blocks: [
      { type: 'list', items: [
        'Use **Generate** for new passwords and replace anything the Vault Health score marks as Weak.',
        'Give one service one password. Never reuse passwords across accounts.',
        'Share the least access needed: View only by default, and add Edit or Delete only when necessary.',
        'Always set an expiry. Use short expiries for one-off access.',
        'For external shares, send the passphrase through a different channel from the e-mail, and never in writing alongside the link.',
        'Review **Share Manager** regularly; revoke shares nobody needs and clear expired ones.',
        'Pause (deactivate) a password or folder to block all its shares at once while you investigate a problem.',
        'Do not paste passwords into chat, e-mail or documents. Share them through CRED 360 instead.',
        'Avoid exporting to CSV. If you must, delete the file as soon as you are done.',
        'Lock your computer when you step away and sign out on shared devices.',
        'Check **Activity Logs** for activity you do not recognise.',
      ] },
      { type: 'callout', variant: 'security', text: 'CRED 360 encrypts stored passwords on the server and never includes them in lists. A password is only sent to your browser when you click Show or Copy, and it hides itself again after 30 seconds.' },
      { type: 'h3', text: 'Activity Logs' },
      { type: 'p', text: '**Activity Logs** is the audit trail. It records actions such as creating, updating, deleting, sharing, revoking and viewing, including views and copies of shared passwords and CSV exports. Filter by action and open an entry to see the **Log Detail**. Admins can switch between **Mine** and **Organization** to see everyone\'s activity.' },
    ],
  },

  // 15 ───────────────────────────────────────────────────────────────────────
  {
    id: 'reporting-bugs',
    title: 'Reporting bugs',
    summary: 'Tell us when something does not work as expected.',
    blocks: [
      { type: 'p', text: 'If something in CRED 360 does not work as expected, report it from inside the app.' },
      { type: 'steps', items: [
        'Open **Bug Reports** in the sidebar (under Account) and click **Report a bug**.',
        'Give it a short title, then describe what you were doing, what you expected and what happened instead.',
        'Pick a **category** and a **severity** (Low, Medium, High or Critical).',
        'Optionally add a screenshot: **Upload** a PNG, JPEG or WebP image (up to 5 MB) or **Capture screen**. You can preview it and remove it before sending.',
        'Submit. You get a reference such as BUG-20261124-7F3A.',
      ] },
      { type: 'p', text: 'Your reports are listed under **My reports** with their current status (Open, In progress, Resolved, Closed or Won’t fix), and you are notified when an Admin changes the status. Admins see **All reports**, can assign a report to someone and add resolution notes, and are notified straight away about High and Critical reports.' },
      { type: 'callout', variant: 'security', text: 'Before attaching a screenshot, make sure no password, passphrase or other secret is visible in it.' },
    ],
  },

  // 16 ───────────────────────────────────────────────────────────────────────
  {
    id: 'troubleshooting',
    title: 'Common issues and troubleshooting',
    summary: 'Quick answers to frequent problems.',
    blocks: [
      { type: 'faq', items: [
        { q: 'I can\'t see a button that a colleague has (for example Create Team, Invite User or Share).', a: 'Buttons depend on your role and, inside a team, on your team-level permissions. Check "Understanding user roles" or ask an Admin.' },
        { q: 'My password field is empty when I edit an entry.', a: 'That is intended. Leave it blank to keep the current password, or type a new one to replace it.' },
        { q: 'The password I revealed disappeared.', a: 'Revealed passwords hide themselves after 30 seconds. Click the eye icon again to show it.' },
        { q: 'My clipboard was emptied after copying.', a: 'CRED 360 clears a copied password from the clipboard after 30 seconds. Paste it before then, or copy it again.' },
        { q: 'A password I created is not on the Passwords screen.', a: 'My Passwords lists only passwords that are not in a folder. Open Folders and select the folder, or use the top-bar search (Ctrl+K).' },
        { q: 'Export CSV says I have exported too many times.', a: 'Exports are limited to 5 per hour. Wait and try again later.' },
        { q: 'I shared externally but lost the passphrase.', a: 'Passphrases are shown only once. Share the same item with the same e-mail again: this issues a new link and passphrase and the old link stops working.' },
        { q: 'The external recipient says the link is locked.', a: 'After 5 wrong passphrase attempts the link locks for 15 minutes. Ask them to wait, then enter the passphrase exactly as you sent it: capital letters and digits in two groups of eight, joined by a hyphen, with no extra spaces.' },
        { q: 'The external recipient says the link has expired or is invalid.', a: 'The link has passed its expiry, was replaced by a newer share, or was revoked. Share the item again to send a fresh link.' },
        { q: 'A recipient can no longer open something I shared.', a: 'Check that the item is not paused (inactive) and that the share has not expired or been revoked in Share Manager.' },
        { q: 'A new team member can\'t see older chat messages.', a: 'That is by design: members see messages from the moment they joined.' },
        { q: 'I\'m not receiving notifications or chat messages live.', a: 'Click Refresh in the notification panel or chat, or reload the page. Make sure your browser is not blocking the site.' },
        { q: 'I was sent back to the sign-in screen.', a: 'Your session ended or you were signed out. Sign in again. If you cannot, your account may have been disabled; contact an Admin.' },
        { q: 'Dates and expiry times look wrong.', a: 'Set your time zone in Settings > Region & Time.' },
      ] },
    ],
  },

  // 17 ───────────────────────────────────────────────────────────────────────
  {
    id: 'signing-out',
    title: 'Signing out and account security',
    summary: 'End your session safely.',
    blocks: [
      { type: 'steps', title: 'Sign out', items: [
        'Click the **Log out** button at the bottom of the sidebar, next to your name, or',
        'Open **Settings > Security** and, next to **Sign out**, click **Log out**.',
      ] },
      { type: 'p', text: 'Signing out ends your session on this browser; you will need to sign in again. **Settings > Security** also shows your **Account role**, your **Active session** on this device, and lets you send yourself a password reset link.' },
      { type: 'callout', variant: 'security', text: 'Always sign out on shared or public computers. If you think someone else has used your account, change your password from Settings > Security straight away, review Activity Logs, and tell an Admin.' },
      { type: 'callout', variant: 'note', text: 'If your account is disabled by an Admin you can no longer sign in. Contact an Admin to restore access.' },
    ],
  },
];
