export interface KitchenStation {
  id: string;
  restaurantId: string;
  name: string;
  displayColor: string;
  categoryIds: string[];
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}
