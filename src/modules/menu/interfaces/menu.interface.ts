export interface MenuItemModifier {
  id: string;
  name: string;
  price: number;
  isDefault?: boolean;
  sortOrder: number;
}

export interface MenuItemModifiers {
  sizes?: MenuItemModifier[];
  spiceLevels?: MenuItemModifier[];
  preparation?: string[];
  addOns?: MenuItemModifier[];
  removals?: string[];
}

export interface MenuItemIngredient {
  inventoryItemId: string;
  inventoryItemName: string;
  quantityUsed: number;
  unit: string;
  costPerUnit: number;
}

export interface ComboComponent {
  menuItemId: string;
  name: string;
  quantity: number;
}

export interface MenuItem {
  id: string;
  name: string;
  description?: string;
  price: number;
  image?: string;
  categoryId: string;
  isAvailable: boolean;
  isVegetarian?: boolean;
  isVegan?: boolean;
  isGlutenFree?: boolean;
  requiresKitchen?: boolean | null;
  isCombo?: boolean;
  comboComponents?: ComboComponent[];
  preparationTime?: number;
  sortOrder: number;
  modifiers?: MenuItemModifiers;
  ingredients?: MenuItemIngredient[];
  foodCost?: number;
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: number;
  barcode?: string;
  barcodeFormat?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MenuCategory {
  id: string;
  name: string;
  description?: string;
  image?: string;
  sortOrder: number;
  isActive: boolean;
  requiresKitchen?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModifierGroupOption {
  id: string;
  name: string;
  price: number;
  isDefault?: boolean;
  sortOrder: number;
}

export interface ModifierGroup {
  id: string;
  name: string;
  required: boolean;
  multiSelect: boolean;
  minSelections?: number;
  maxSelections?: number;
  options: ModifierGroupOption[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface MenuGroup {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  itemIds: string[];
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface POSTab {
  id: string;
  type: 'category' | 'group';
  referenceId: string;
  sortOrder: number;
}

export interface POSLayout {
  tabs: POSTab[];
}

export interface MenuData {
  categories: MenuCategory[];
  items: MenuItem[];
  modifierGroups: ModifierGroup[];
  groups?: MenuGroup[];
  posLayout?: POSLayout;
}

export interface MenuResponse {
  categories: MenuCategory[];
  items: MenuItem[];
  modifierGroups: ModifierGroup[];
  groups?: MenuGroup[];
  posLayout?: POSLayout;
  totalCategories: number;
  totalItems: number;
  totalModifierGroups: number;
  menuVersion: number;
  lastPublished?: string;
}
