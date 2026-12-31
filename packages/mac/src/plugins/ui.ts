import { Markdown } from '../chat/Markdown.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { ActionsContext, ActionsDropdown } from '../components/SpecMenu.js';
import { Badge, Button, Dot, IconButton, Segmented, Tip } from '../components/ui.js';
import { PluginChat } from './PluginChat.js';

/** Beluga's own React parts for a mod (`beluga.ui`, docs/plugins.md): the ones the window itself is drawn with. */
export const UI = Object.freeze({ Badge, Button, Chat: PluginChat, ContextMenu: ActionsContext, Dot, Icon, IconButton, Markdown, Menu: ActionsDropdown, ProjectIcon, Segmented, Tip });
