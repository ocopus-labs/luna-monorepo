import Root from './SidebarRoot.svelte';
import Nav from './SidebarNav.svelte';
import Group from './SidebarGroup.svelte';
import Item from './SidebarItem.svelte';

/** Desktop navigation: `Root` > `Nav` > `Group` > `Item`. Feed it the capability-filtered nav list. */
export const Sidebar = { Root, Nav, Group, Item };
