/**
 * Menu templates for onboarding wizard.
 * Each template provides categories with sample items, realistic names and prices.
 */

export interface TemplateItem {
  name: string;
  description: string;
  price: number;
  image?: string;
  isVegetarian?: boolean;
  isVegan?: boolean;
  isGlutenFree?: boolean;
  preparationTime?: number; // minutes
  /**
   * Booked staff time, for service verticals (salon/spa). Seeded so a new
   * salon has bookable services immediately rather than a catalog someone has
   * to go and put durations on before anything can be scheduled.
   */
  durationMinutes?: number;
  /** HSN/SAC code (retail templates: goods carry their HSN on the invoice). */
  taxCode?: string;
  /**
   * QA ONB-2 (retail): the style's size × colour matrix, made with the RX-13
   * generator after the items are written: a SKU per variant from the
   * default pattern, an in-store EAN-13 each and, with Inventory on, a stock
   * item each. The variants inherit the item's price; `mrp` is the printed
   * MRP of every variant.
   */
  variants?: TemplateVariants;
}

export interface TemplateVariants {
  /** Shared by the style's variants; the SKU pattern starts with it. */
  styleCode: string;
  /** 1–2 axes, colour first (the grid's rows), size last (its columns). */
  axes: { key: string; label: string; values: string[] }[];
  mrp?: number;
}

export interface TemplateCategory {
  name: string;
  description: string;
  items: TemplateItem[];
}

export interface MenuTemplate {
  label: string;
  categories: TemplateCategory[];
}

/**
 * A retail style: colours down, sizes across (either may be empty), sold at
 * its MRP. The HSN codes are the usual chapter headings for the goods (61
 * knitted / 62 woven apparel, 64 footwear, …); the shop checks them, and the
 * GST rate stays the business's own until it sets one per item.
 */
function retailStyle(
  name: string,
  description: string,
  price: number,
  taxCode: string,
  styleCode: string,
  colours: string[],
  sizes: string[],
): TemplateItem {
  const axes = [
    ...(colours.length
      ? [{ key: 'colour', label: 'Colour', values: colours }]
      : []),
    ...(sizes.length ? [{ key: 'size', label: 'Size', values: sizes }] : []),
  ];
  return {
    name,
    description,
    price,
    taxCode,
    ...(axes.length ? { variants: { styleCode, axes, mrp: price } } : {}),
  };
}

const ADULT_SIZES = ['S', 'M', 'L', 'XL'];
const MEN_SHOES = ['6', '7', '8', '9', '10'];
const WOMEN_SHOES = ['3', '4', '5', '6', '7'];

export const MENU_TEMPLATES: Record<string, MenuTemplate> = {
  indian: {
    label: 'Indian Restaurant',
    categories: [
      {
        name: 'Starters',
        description: 'Appetizers and small bites',
        items: [
          {
            name: 'Paneer Tikka',
            description: 'Marinated cottage cheese grilled in tandoor',
            price: 280,
            image:
              'https://images.unsplash.com/photo-1666001120694-3ebe8fd207be?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 15,
          },
          {
            name: 'Chicken 65',
            description: 'Spicy deep-fried chicken bites',
            price: 320,
            image:
              'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=400&h=300&fit=crop',
            preparationTime: 12,
          },
          {
            name: 'Samosa (2 pcs)',
            description: 'Crispy pastry with spiced potato filling',
            price: 120,
            image:
              'https://images.unsplash.com/photo-1601050690597-df0568f70950?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 8,
          },
          {
            name: 'Aloo Tikki',
            description: 'Pan-fried potato patties with chutneys',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1601050690597-df0568f70950?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 10,
          },
          {
            name: 'Tandoori Prawns',
            description: 'Jumbo prawns marinated in tandoori spices',
            price: 450,
            image:
              'https://images.unsplash.com/photo-1589302168068-964664d93dc0?w=400&h=300&fit=crop',
            isGlutenFree: true,
            preparationTime: 18,
          },
        ],
      },
      {
        name: 'Main Course',
        description: 'Hearty main dishes',
        items: [
          {
            name: 'Butter Chicken',
            description: 'Creamy tomato-based chicken curry',
            price: 350,
            image:
              'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=400&h=300&fit=crop',
            isGlutenFree: true,
            preparationTime: 20,
          },
          {
            name: 'Paneer Butter Masala',
            description: 'Cottage cheese in rich tomato gravy',
            price: 280,
            image:
              'https://images.unsplash.com/photo-1666001120694-3ebe8fd207be?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 18,
          },
          {
            name: 'Dal Makhani',
            description: 'Slow-cooked black lentils with cream',
            price: 220,
            image:
              'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 15,
          },
          {
            name: 'Chicken Biryani',
            description: 'Fragrant basmati rice with spiced chicken',
            price: 320,
            image:
              'https://images.unsplash.com/photo-1589302168068-964664d93dc0?w=400&h=300&fit=crop',
            isGlutenFree: true,
            preparationTime: 25,
          },
          {
            name: 'Mutton Rogan Josh',
            description: 'Kashmiri-style lamb curry',
            price: 420,
            image:
              'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=400&h=300&fit=crop',
            isGlutenFree: true,
            preparationTime: 30,
          },
        ],
      },
      {
        name: 'Breads',
        description: 'Fresh baked Indian breads',
        items: [
          {
            name: 'Butter Naan',
            description: 'Soft leavened bread with butter',
            price: 60,
            image:
              'https://images.unsplash.com/photo-1697155406014-04dc649b0953?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 5,
          },
          {
            name: 'Garlic Naan',
            description: 'Naan topped with garlic and herbs',
            price: 70,
            image:
              'https://images.unsplash.com/photo-1697155406014-04dc649b0953?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 5,
          },
          {
            name: 'Tandoori Roti',
            description: 'Whole wheat bread from tandoor',
            price: 40,
            image:
              'https://images.unsplash.com/photo-1697155406014-04dc649b0953?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 5,
          },
        ],
      },
      {
        name: 'Beverages',
        description: 'Refreshing drinks',
        items: [
          {
            name: 'Masala Chai',
            description: 'Spiced Indian tea',
            price: 50,
            image:
              'https://images.unsplash.com/photo-1534778101976-62847782c213?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Mango Lassi',
            description: 'Sweet yogurt drink with mango',
            price: 120,
            image:
              'https://images.unsplash.com/photo-1623065422902-30a2d299bbe4?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Fresh Lime Soda',
            description: 'Lime juice with soda water',
            price: 80,
            image:
              'https://images.unsplash.com/photo-1623065422902-30a2d299bbe4?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 2,
          },
        ],
      },
      {
        name: 'Desserts',
        description: 'Sweet treats',
        items: [
          {
            name: 'Gulab Jamun (2 pcs)',
            description: 'Deep-fried milk balls in sugar syrup',
            price: 100,
            image:
              'https://images.unsplash.com/photo-1666190092159-3171cf0fbb12?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 5,
          },
          {
            name: 'Rasmalai',
            description: 'Cottage cheese dumplings in sweet milk',
            price: 120,
            image:
              'https://images.unsplash.com/photo-1666190092159-3171cf0fbb12?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
        ],
      },
    ],
  },

  italian: {
    label: 'Italian Restaurant',
    categories: [
      {
        name: 'Antipasti',
        description: 'Starters and appetizers',
        items: [
          {
            name: 'Bruschetta',
            description: 'Toasted bread with tomato and basil',
            price: 350,
            image:
              'https://images.unsplash.com/photo-1506280754576-f6fa8a873550?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 8,
          },
          {
            name: 'Caprese Salad',
            description: 'Fresh mozzarella, tomato and basil',
            price: 400,
            image:
              'https://images.unsplash.com/photo-1595587870672-c79b47875c6a?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Arancini',
            description: 'Fried risotto balls with cheese',
            price: 380,
            image:
              'https://images.unsplash.com/photo-1506280754576-f6fa8a873550?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 12,
          },
          {
            name: 'Minestrone Soup',
            description: 'Classic Italian vegetable soup',
            price: 300,
            image:
              'https://images.unsplash.com/photo-1595587870672-c79b47875c6a?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 10,
          },
        ],
      },
      {
        name: 'Pasta',
        description: 'Fresh and dried pasta dishes',
        items: [
          {
            name: 'Spaghetti Carbonara',
            description: 'Egg, cheese, pancetta and black pepper',
            price: 550,
            image:
              'https://images.unsplash.com/photo-1633337474564-1d9478ca4e2e?w=400&h=300&fit=crop',
            preparationTime: 15,
          },
          {
            name: 'Penne Arrabbiata',
            description: 'Penne in spicy tomato sauce',
            price: 450,
            image:
              'https://images.unsplash.com/photo-1621996346565-e3dbc646d9a9?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 15,
          },
          {
            name: 'Fettuccine Alfredo',
            description: 'Creamy parmesan sauce',
            price: 500,
            image:
              'https://images.unsplash.com/photo-1633337474564-1d9478ca4e2e?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 15,
          },
          {
            name: 'Lasagna Bolognese',
            description: 'Layered pasta with meat sauce and bechamel',
            price: 600,
            image:
              'https://images.unsplash.com/photo-1709429790175-b02bb1b19207?w=400&h=300&fit=crop',
            preparationTime: 20,
          },
          {
            name: 'Aglio e Olio',
            description: 'Garlic, olive oil and chili flakes',
            price: 420,
            image:
              'https://images.unsplash.com/photo-1621996346565-e3dbc646d9a9?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 12,
          },
        ],
      },
      {
        name: 'Pizza',
        description: 'Wood-fired pizzas',
        items: [
          {
            name: 'Margherita',
            description: 'Tomato, mozzarella and basil',
            price: 450,
            image:
              'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 15,
          },
          {
            name: 'Pepperoni',
            description: 'Spicy pepperoni with mozzarella',
            price: 550,
            image:
              'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=400&h=300&fit=crop',
            preparationTime: 15,
          },
          {
            name: 'Quattro Formaggi',
            description: 'Four cheese pizza',
            price: 600,
            image:
              'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 15,
          },
          {
            name: 'Prosciutto e Funghi',
            description: 'Ham and mushroom',
            price: 580,
            image:
              'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=400&h=300&fit=crop',
            preparationTime: 15,
          },
        ],
      },
      {
        name: 'Beverages',
        description: 'Drinks',
        items: [
          {
            name: 'Espresso',
            description: 'Single shot espresso',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1485808191679-5f86510681a2?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Italian Soda',
            description: 'Flavored sparkling soda',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1485808191679-5f86510681a2?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
        ],
      },
      {
        name: 'Desserts',
        description: 'Italian sweets',
        items: [
          {
            name: 'Tiramisu',
            description: 'Coffee-soaked ladyfingers with mascarpone',
            price: 400,
            image:
              'https://images.unsplash.com/photo-1571877227200-a0d98ea607e9?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 5,
          },
          {
            name: 'Panna Cotta',
            description: 'Vanilla cream with berry compote',
            price: 350,
            image:
              'https://images.unsplash.com/photo-1571877227200-a0d98ea607e9?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
        ],
      },
    ],
  },

  cafe: {
    label: 'Cafe',
    categories: [
      {
        name: 'Hot Drinks',
        description: 'Coffee, tea and hot beverages',
        items: [
          {
            name: 'Cappuccino',
            description: 'Espresso with steamed milk foam',
            price: 180,
            image:
              'https://images.unsplash.com/photo-1534778101976-62847782c213?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
          {
            name: 'Cafe Latte',
            description: 'Espresso with steamed milk',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1534778101976-62847782c213?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
          {
            name: 'Americano',
            description: 'Espresso with hot water',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1485808191679-5f86510681a2?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Hot Chocolate',
            description: 'Rich chocolate with steamed milk',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1643641543738-04aac0809fb0?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
        ],
      },
      {
        name: 'Cold Drinks',
        description: 'Iced and blended beverages',
        items: [
          {
            name: 'Iced Latte',
            description: 'Espresso over ice with cold milk',
            price: 220,
            image:
              'https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
          {
            name: 'Cold Brew',
            description: '12-hour steeped cold coffee',
            price: 250,
            image:
              'https://images.unsplash.com/photo-1561641377-f7456d23aa9b?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Mango Smoothie',
            description: 'Fresh mango blended with yogurt',
            price: 280,
            image:
              'https://images.unsplash.com/photo-1623065422902-30a2d299bbe4?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Iced Tea',
            description: 'Brewed tea over ice with lemon',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
        ],
      },
      {
        name: 'Snacks',
        description: 'Light bites',
        items: [
          {
            name: 'Croissant',
            description: 'Buttery flaky pastry',
            price: 120,
            image:
              'https://images.unsplash.com/photo-1623334044303-241021148842?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 3,
          },
          {
            name: 'Blueberry Muffin',
            description: 'Fresh-baked with real blueberries',
            price: 140,
            image:
              'https://images.unsplash.com/photo-1607958996333-41aef7caefaa?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 2,
          },
          {
            name: 'Chocolate Brownie',
            description: 'Rich fudgy brownie',
            price: 160,
            image:
              'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 2,
          },
          {
            name: 'Cookie (2 pcs)',
            description: 'Assorted fresh-baked cookies',
            price: 100,
            image:
              'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 2,
          },
        ],
      },
      {
        name: 'Sandwiches',
        description: 'Fresh sandwiches and wraps',
        items: [
          {
            name: 'Grilled Cheese',
            description: 'Cheddar and mozzarella on sourdough',
            price: 250,
            image:
              'https://images.unsplash.com/photo-1528736235302-52922df5c122?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 8,
          },
          {
            name: 'Club Sandwich',
            description: 'Triple-decker with chicken and bacon',
            price: 320,
            image:
              'https://images.unsplash.com/photo-1665233272941-ae681d11fc06?w=400&h=300&fit=crop',
            preparationTime: 10,
          },
          {
            name: 'Veggie Wrap',
            description: 'Grilled vegetables in a tortilla',
            price: 280,
            image:
              'https://images.unsplash.com/photo-1681072530653-db8fe2538631?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 8,
          },
        ],
      },
      {
        name: 'Pastries',
        description: 'Fresh baked daily',
        items: [
          {
            name: 'Cinnamon Roll',
            description: 'Warm with cream cheese glaze',
            price: 180,
            image:
              'https://images.unsplash.com/photo-1645995575875-ea6511c9d127?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 3,
          },
          {
            name: 'Danish Pastry',
            description: 'Flaky pastry with fruit filling',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1623334044303-241021148842?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 2,
          },
          {
            name: 'Bagel with Cream Cheese',
            description: 'Toasted bagel with spread',
            price: 160,
            image:
              'https://images.unsplash.com/photo-1623334044303-241021148842?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 5,
          },
        ],
      },
    ],
  },

  bar: {
    label: 'Bar and Lounge',
    categories: [
      {
        name: 'Cocktails',
        description: 'Signature and classic cocktails',
        items: [
          {
            name: 'Mojito',
            description: 'Rum, lime, mint and soda',
            price: 450,
            image:
              'https://images.unsplash.com/photo-1659046842567-2787b5c9c2fe?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Old Fashioned',
            description: 'Bourbon, bitters and orange',
            price: 550,
            image:
              'https://images.unsplash.com/photo-1659046842567-2787b5c9c2fe?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Margarita',
            description: 'Tequila, lime and triple sec',
            price: 500,
            image:
              'https://images.unsplash.com/photo-1655546837806-76a6dd54ee2b?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Cosmopolitan',
            description: 'Vodka, cranberry and lime',
            price: 480,
            image:
              'https://images.unsplash.com/photo-1655546837806-76a6dd54ee2b?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Long Island Iced Tea',
            description: 'Multi-spirit classic',
            price: 550,
            image:
              'https://images.unsplash.com/photo-1659046842567-2787b5c9c2fe?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
        ],
      },
      {
        name: 'Mocktails',
        description: 'Non-alcoholic cocktails',
        items: [
          {
            name: 'Virgin Mojito',
            description: 'Lime, mint and soda',
            price: 250,
            image:
              'https://images.unsplash.com/photo-1659046842567-2787b5c9c2fe?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
          {
            name: 'Shirley Temple',
            description: 'Ginger ale with grenadine',
            price: 220,
            image:
              'https://images.unsplash.com/photo-1655546837806-76a6dd54ee2b?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Blue Lagoon',
            description: 'Blue curacao syrup with lemonade',
            price: 280,
            image:
              'https://images.unsplash.com/photo-1655546837806-76a6dd54ee2b?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
          {
            name: 'Fruit Punch',
            description: 'Mixed fruit juice blend',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1623065422902-30a2d299bbe4?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
        ],
      },
      {
        name: 'Beer',
        description: 'Draft and bottled beers',
        items: [
          {
            name: 'Domestic Pint',
            description: 'Local craft beer on draft',
            price: 300,
            image:
              'https://images.unsplash.com/photo-1615332579037-3c44b3660b53?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Imported Pint',
            description: 'Premium imported beer',
            price: 450,
            image:
              'https://images.unsplash.com/photo-1615332579037-3c44b3660b53?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Beer Bucket (5)',
            description: 'Five bottles on ice',
            price: 1200,
            image:
              'https://images.unsplash.com/photo-1615332579037-3c44b3660b53?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
        ],
      },
      {
        name: 'Bar Snacks',
        description: 'Bites to pair with drinks',
        items: [
          {
            name: 'French Fries',
            description: 'Crispy salted fries',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1630384060421-cb20d0e0649d?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 8,
          },
          {
            name: 'Chicken Wings (8 pcs)',
            description: 'Tossed in hot sauce',
            price: 400,
            image:
              'https://images.unsplash.com/photo-1567620832903-9fc6debc209f?w=400&h=300&fit=crop',
            isGlutenFree: true,
            preparationTime: 15,
          },
          {
            name: 'Nachos Grande',
            description: 'Loaded nachos with cheese and salsa',
            price: 350,
            image:
              'https://images.unsplash.com/photo-1582169296194-e4d644c48063?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 10,
          },
          {
            name: 'Fish and Chips',
            description: 'Beer-battered fish with tartar sauce',
            price: 450,
            image:
              'https://images.unsplash.com/photo-1579208030886-b937da0925dc?w=400&h=300&fit=crop',
            preparationTime: 15,
          },
        ],
      },
    ],
  },

  bakery: {
    label: 'Bakery',
    categories: [
      {
        name: 'Breads',
        description: 'Fresh baked breads',
        items: [
          {
            name: 'Sourdough Loaf',
            description: 'Artisan sourdough bread',
            price: 250,
            image:
              'https://images.unsplash.com/photo-1597604391235-a7429b4b350c?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 10,
          },
          {
            name: 'Whole Wheat Bread',
            description: 'Healthy whole grain loaf',
            price: 180,
            image:
              'https://images.unsplash.com/photo-1597604391235-a7429b4b350c?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 10,
          },
          {
            name: 'Baguette',
            description: 'Classic French bread',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1597604391235-a7429b4b350c?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 10,
          },
          {
            name: 'Focaccia',
            description: 'Italian herb flatbread',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1597604391235-a7429b4b350c?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 12,
          },
        ],
      },
      {
        name: 'Cakes',
        description: 'Celebration and everyday cakes',
        items: [
          {
            name: 'Chocolate Cake (slice)',
            description: 'Rich dark chocolate layers',
            price: 250,
            image:
              'https://images.unsplash.com/photo-1700448293876-07dca826c161?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 5,
          },
          {
            name: 'Red Velvet (slice)',
            description: 'Cream cheese frosting',
            price: 280,
            image:
              'https://images.unsplash.com/photo-1586788680434-30d324b2d46f?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 5,
          },
          {
            name: 'Cheesecake (slice)',
            description: 'Classic New York style',
            price: 300,
            image:
              'https://images.unsplash.com/photo-1716579866950-54abe7d4286f?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Custom Cake (1 kg)',
            description: 'Made to order, any flavor',
            price: 1200,
            image:
              'https://images.unsplash.com/photo-1700448293876-07dca826c161?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 10,
          },
        ],
      },
      {
        name: 'Pastries',
        description: 'Flaky and sweet pastries',
        items: [
          {
            name: 'Croissant',
            description: 'Buttery French pastry',
            price: 100,
            image:
              'https://images.unsplash.com/photo-1623334044303-241021148842?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 3,
          },
          {
            name: 'Pain au Chocolat',
            description: 'Chocolate-filled croissant',
            price: 130,
            image:
              'https://images.unsplash.com/photo-1623334044303-241021148842?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 3,
          },
          {
            name: 'Apple Turnover',
            description: 'Flaky pastry with apple filling',
            price: 120,
            image:
              'https://images.unsplash.com/photo-1623334044303-241021148842?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 3,
          },
          {
            name: 'Eclair',
            description: 'Choux pastry with cream filling',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1552598827-ea6f80fcbcfc?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 3,
          },
        ],
      },
      {
        name: 'Cookies',
        description: 'Fresh-baked cookies',
        items: [
          {
            name: 'Chocolate Chip (3 pcs)',
            description: 'Classic with dark chocolate',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 2,
          },
          {
            name: 'Oatmeal Raisin (3 pcs)',
            description: 'Wholesome and chewy',
            price: 130,
            image:
              'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 2,
          },
          {
            name: 'Macaron Box (6 pcs)',
            description: 'Assorted French macarons',
            price: 400,
            image:
              'https://images.unsplash.com/photo-1558326567-98ae2405596b?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 2,
          },
        ],
      },
      {
        name: 'Beverages',
        description: 'Hot and cold drinks',
        items: [
          {
            name: 'Filter Coffee',
            description: 'Freshly brewed',
            price: 100,
            image:
              'https://images.unsplash.com/photo-1485808191679-5f86510681a2?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
          {
            name: 'Chai Latte',
            description: 'Spiced tea with milk',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1534778101976-62847782c213?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
          {
            name: 'Fresh Juice',
            description: 'Seasonal fruit juice',
            price: 120,
            image:
              'https://images.unsplash.com/photo-1623065422902-30a2d299bbe4?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 4,
          },
        ],
      },
    ],
  },

  'fast-food': {
    label: 'Fast Food',
    categories: [
      {
        name: 'Burgers',
        description: 'Signature burgers',
        items: [
          {
            name: 'Classic Cheeseburger',
            description: 'Beef patty with cheese and vegetables',
            price: 250,
            image:
              'https://images.unsplash.com/photo-1572802419224-296b0aeee0d9?w=400&h=300&fit=crop',
            preparationTime: 10,
          },
          {
            name: 'Chicken Burger',
            description: 'Crispy chicken with lettuce and mayo',
            price: 220,
            image:
              'https://images.unsplash.com/photo-1572802419224-296b0aeee0d9?w=400&h=300&fit=crop',
            preparationTime: 10,
          },
          {
            name: 'Veggie Burger',
            description: 'Plant-based patty with fresh toppings',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1572802419224-296b0aeee0d9?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 10,
          },
          {
            name: 'Double Stack',
            description: 'Two patties with extra cheese',
            price: 350,
            image:
              'https://images.unsplash.com/photo-1572802419224-296b0aeee0d9?w=400&h=300&fit=crop',
            preparationTime: 12,
          },
        ],
      },
      {
        name: 'Wraps',
        description: 'Rolled wraps and burritos',
        items: [
          {
            name: 'Chicken Shawarma',
            description: 'Grilled chicken with garlic sauce',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1530469912745-a215c6b256ea?w=400&h=300&fit=crop',
            preparationTime: 8,
          },
          {
            name: 'Paneer Wrap',
            description: 'Spiced cottage cheese in tortilla',
            price: 180,
            image:
              'https://images.unsplash.com/photo-1681072530653-db8fe2538631?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 8,
          },
          {
            name: 'Falafel Wrap',
            description: 'Crispy falafel with tahini',
            price: 190,
            image:
              'https://images.unsplash.com/photo-1681072530653-db8fe2538631?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            preparationTime: 8,
          },
        ],
      },
      {
        name: 'Sides',
        description: 'Sides and extras',
        items: [
          {
            name: 'French Fries (Regular)',
            description: 'Crispy golden fries',
            price: 100,
            image:
              'https://images.unsplash.com/photo-1630384060421-cb20d0e0649d?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 6,
          },
          {
            name: 'Onion Rings',
            description: 'Battered and deep-fried',
            price: 130,
            image:
              'https://images.unsplash.com/photo-1639024471283-03518883512d?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 8,
          },
          {
            name: 'Coleslaw',
            description: 'Creamy cabbage slaw',
            price: 80,
            image:
              'https://images.unsplash.com/photo-1630384060421-cb20d0e0649d?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Cheese Fries',
            description: 'Fries topped with melted cheese',
            price: 150,
            image:
              'https://images.unsplash.com/photo-1630384060421-cb20d0e0649d?w=400&h=300&fit=crop',
            isVegetarian: true,
            preparationTime: 8,
          },
        ],
      },
      {
        name: 'Beverages',
        description: 'Drinks',
        items: [
          {
            name: 'Cola',
            description: 'Chilled soft drink',
            price: 60,
            image:
              'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 2,
          },
          {
            name: 'Milkshake',
            description: 'Thick and creamy, choice of flavor',
            price: 180,
            image:
              'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=400&h=300&fit=crop',
            isVegetarian: true,
            isGlutenFree: true,
            preparationTime: 5,
          },
          {
            name: 'Iced Tea',
            description: 'Sweetened or unsweetened',
            price: 80,
            image:
              'https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 3,
          },
          {
            name: 'Water Bottle',
            description: '500ml bottled water',
            price: 30,
            image:
              'https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=400&h=300&fit=crop',
            isVegetarian: true,
            isVegan: true,
            isGlutenFree: true,
            preparationTime: 1,
          },
        ],
      },
      {
        name: 'Combos',
        description: 'Value meal combos',
        items: [
          {
            name: 'Burger Combo',
            description: 'Burger + fries + drink',
            price: 350,
            image:
              'https://images.unsplash.com/photo-1572802419224-296b0aeee0d9?w=400&h=300&fit=crop',
            preparationTime: 12,
          },
          {
            name: 'Wrap Combo',
            description: 'Wrap + fries + drink',
            price: 320,
            image:
              'https://images.unsplash.com/photo-1530469912745-a215c6b256ea?w=400&h=300&fit=crop',
            preparationTime: 10,
          },
          {
            name: 'Family Pack',
            description: '4 burgers + 2 fries + 4 drinks',
            price: 1100,
            image:
              'https://images.unsplash.com/photo-1572802419224-296b0aeee0d9?w=400&h=300&fit=crop',
            preparationTime: 15,
          },
        ],
      },
    ],
  },

  salon: {
    label: 'Salon and Spa',
    categories: [
      {
        name: 'Haircuts',
        description: 'Hair cutting services',
        items: [
          {
            name: "Men's Haircut",
            description: 'Cut, wash and style',
            price: 400,
            durationMinutes: 30,
            image:
              'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&h=300&fit=crop',
          },
          {
            name: "Women's Haircut",
            description: 'Cut, wash and blowdry',
            price: 800,
            durationMinutes: 60,
            image:
              'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&h=300&fit=crop',
          },
          {
            name: "Kids' Haircut",
            description: 'For children under 12',
            price: 250,
            durationMinutes: 30,
            image:
              'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&h=300&fit=crop',
          },
          {
            name: 'Beard Trim',
            description: 'Shape and trim',
            price: 200,
            durationMinutes: 15,
            image:
              'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&h=300&fit=crop',
          },
        ],
      },
      {
        name: 'Coloring',
        description: 'Hair coloring services',
        items: [
          {
            name: 'Global Color',
            description: 'Full head single color',
            price: 2000,
            durationMinutes: 120,
            image:
              'https://images.unsplash.com/photo-1712213396688-c6f2d536671f?w=400&h=300&fit=crop',
          },
          {
            name: 'Highlights',
            description: 'Partial or full highlights',
            price: 3000,
            durationMinutes: 150,
            image:
              'https://images.unsplash.com/photo-1712213396688-c6f2d536671f?w=400&h=300&fit=crop',
          },
          {
            name: 'Root Touch-up',
            description: 'Regrowth color correction',
            price: 1000,
            durationMinutes: 60,
            image:
              'https://images.unsplash.com/photo-1712213396688-c6f2d536671f?w=400&h=300&fit=crop',
          },
        ],
      },
      {
        name: 'Treatments',
        description: 'Hair and skin treatments',
        items: [
          {
            name: 'Keratin Treatment',
            description: 'Smoothing and frizz control',
            price: 4000,
            durationMinutes: 180,
            image:
              'https://images.unsplash.com/photo-1712213396688-c6f2d536671f?w=400&h=300&fit=crop',
          },
          {
            name: 'Hair Spa',
            description: 'Deep conditioning treatment',
            price: 1200,
            durationMinutes: 60,
            image:
              'https://images.unsplash.com/photo-1712213396688-c6f2d536671f?w=400&h=300&fit=crop',
          },
          {
            name: 'Scalp Treatment',
            description: 'Anti-dandruff or nourishing',
            price: 800,
            durationMinutes: 45,
            image:
              'https://images.unsplash.com/photo-1712213396688-c6f2d536671f?w=400&h=300&fit=crop',
          },
        ],
      },
      {
        name: 'Styling',
        description: 'Blowouts and event styling',
        items: [
          {
            name: 'Blowdry and Style',
            description: 'Wash, blowdry and style',
            price: 600,
            durationMinutes: 45,
            image:
              'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&h=300&fit=crop',
          },
          {
            name: 'Bridal Styling',
            description: 'Complete bridal hair package',
            price: 5000,
            durationMinutes: 180,
            image:
              'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&h=300&fit=crop',
          },
          {
            name: 'Updo',
            description: 'Formal updo for events',
            price: 1500,
            durationMinutes: 60,
            image:
              'https://images.unsplash.com/photo-1560066984-138dadb4c035?w=400&h=300&fit=crop',
          },
        ],
      },
      {
        name: 'Grooming',
        description: 'Grooming and beauty services',
        items: [
          {
            name: 'Facial',
            description: 'Deep cleansing facial',
            price: 1000,
            durationMinutes: 60,
            image:
              'https://images.unsplash.com/photo-1643684391140-c5056cfd3436?w=400&h=300&fit=crop',
          },
          {
            name: 'Manicure',
            description: 'Nail shaping, cuticle care and polish',
            price: 500,
            durationMinutes: 45,
            image:
              'https://images.unsplash.com/photo-1632345031435-8727f6897d53?w=400&h=300&fit=crop',
          },
          {
            name: 'Pedicure',
            description: 'Foot care and nail polish',
            price: 700,
            durationMinutes: 60,
            image:
              'https://images.unsplash.com/photo-1632345031435-8727f6897d53?w=400&h=300&fit=crop',
          },
        ],
      },
    ],
  },

  gym: {
    label: 'Gym and Fitness',
    categories: [
      {
        name: 'Memberships',
        description: 'Membership plans',
        items: [
          {
            name: 'Monthly Membership',
            description: 'Full gym access for 30 days',
            price: 2000,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
          {
            name: 'Quarterly Membership',
            description: '3-month access with savings',
            price: 5000,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
          {
            name: 'Annual Membership',
            description: 'Best value, 12-month access',
            price: 15000,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
        ],
      },
      {
        name: 'Personal Training',
        description: 'One-on-one training sessions',
        items: [
          {
            name: 'Single PT Session',
            description: '1-hour personal training',
            price: 800,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
          {
            name: 'PT Pack (10 sessions)',
            description: '10 sessions with discount',
            price: 6500,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
          {
            name: 'PT Pack (20 sessions)',
            description: '20 sessions, best value',
            price: 11000,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
        ],
      },
      {
        name: 'Group Classes',
        description: 'Fitness classes',
        items: [
          {
            name: 'Yoga Class',
            description: '1-hour guided yoga session',
            price: 300,
            image:
              'https://images.unsplash.com/photo-1549576490-b0b4831ef60a?w=400&h=300&fit=crop',
          },
          {
            name: 'HIIT Class',
            description: 'High-intensity interval training',
            price: 350,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
          {
            name: 'Zumba Class',
            description: 'Dance fitness class',
            price: 300,
            image:
              'https://images.unsplash.com/photo-1549576490-b0b4831ef60a?w=400&h=300&fit=crop',
          },
          {
            name: 'Spin Class',
            description: 'Indoor cycling session',
            price: 400,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
        ],
      },
      {
        name: 'Add-ons',
        description: 'Extra services',
        items: [
          {
            name: 'Locker Rental (Monthly)',
            description: 'Personal locker access',
            price: 300,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
          {
            name: 'Towel Service (Monthly)',
            description: 'Fresh towels every visit',
            price: 200,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
          {
            name: 'Body Composition Analysis',
            description: 'InBody scan and report',
            price: 500,
            image:
              'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=400&h=300&fit=crop',
          },
        ],
      },
    ],
  },
  // ── Retail (QA ONB-2) ────────────────────────────────────────────────
  apparel: {
    label: 'Clothing store',
    categories: [
      {
        name: 'Men',
        description: 'Shirts, T-shirts and jeans',
        items: [
          retailStyle(
            'Cotton Crew T-shirt',
            'Round neck, 100% cotton',
            499,
            '610910',
            'TEE-CREW',
            ['Black', 'White', 'Navy'],
            ADULT_SIZES,
          ),
          retailStyle(
            'Oxford Shirt',
            'Button-down collar, full sleeves',
            1299,
            '620520',
            'OXF-SHIRT',
            ['White', 'Sky Blue'],
            ADULT_SIZES,
          ),
          retailStyle(
            'Slim Jeans',
            'Stretch denim, mid rise',
            1799,
            '620342',
            'JEAN-SLIM',
            ['Indigo', 'Black'],
            ['30', '32', '34', '36'],
          ),
        ],
      },
      {
        name: 'Women',
        description: 'Kurtas, dresses and leggings',
        items: [
          retailStyle(
            'Cotton Kurta',
            'Straight cut, three-quarter sleeves',
            999,
            '620442',
            'KURTA-COT',
            ['Maroon', 'Mustard', 'Teal'],
            ADULT_SIZES,
          ),
          retailStyle(
            'Printed Dress',
            'A-line, knee length',
            1499,
            '620442',
            'DRESS-PRT',
            ['Navy', 'Rust'],
            ['S', 'M', 'L'],
          ),
          retailStyle(
            'Leggings',
            'Ankle length, cotton lycra',
            399,
            '610462',
            'LEG-ANK',
            ['Black', 'Navy', 'Maroon'],
            ADULT_SIZES,
          ),
        ],
      },
      {
        name: 'Kids',
        description: 'Everyday wear for kids',
        items: [
          retailStyle(
            'Kids T-shirt',
            'Soft cotton, printed',
            349,
            '610910',
            'KIDS-TEE',
            ['Red', 'Yellow', 'Blue'],
            ['2-3Y', '4-5Y', '6-7Y'],
          ),
        ],
      },
      {
        name: 'Accessories',
        description: 'Belts and socks',
        items: [
          retailStyle(
            'Leather Belt',
            'Genuine leather, pin buckle',
            699,
            '420330',
            'BELT-LTH',
            ['Black', 'Brown'],
            ['32', '34', '36', '38'],
          ),
          retailStyle(
            'Cotton Socks (3 pairs)',
            'Ankle length, free size',
            299,
            '611595',
            'SOCK-3P',
            ['Black', 'Grey'],
            [],
          ),
        ],
      },
    ],
  },
  footwear: {
    label: 'Footwear store',
    categories: [
      {
        name: 'Men',
        description: 'Formal and casual shoes',
        items: [
          retailStyle(
            'Leather Formal Shoes',
            'Derby, leather upper',
            2499,
            '640399',
            'FRM-DERBY',
            ['Black', 'Brown'],
            MEN_SHOES,
          ),
          retailStyle(
            'Canvas Sneakers',
            'Lace-up, rubber sole',
            1299,
            '640419',
            'SNK-CNV',
            ['White', 'Navy'],
            MEN_SHOES,
          ),
        ],
      },
      {
        name: 'Women',
        description: 'Sandals and flats',
        items: [
          retailStyle(
            'Block Heel Sandals',
            'Ankle strap, 2 inch heel',
            1199,
            '640299',
            'SND-BLK',
            ['Black', 'Tan'],
            WOMEN_SHOES,
          ),
          retailStyle(
            'Ballet Flats',
            'Cushioned insole',
            899,
            '640299',
            'FLT-BAL',
            ['Black', 'Beige'],
            WOMEN_SHOES,
          ),
        ],
      },
      {
        name: 'Kids',
        description: 'School and play',
        items: [
          retailStyle(
            'School Shoes',
            'Velcro strap, non-marking sole',
            799,
            '640299',
            'SCH-VEL',
            ['Black'],
            ['10C', '11C', '12C', '13C', '1'],
          ),
        ],
      },
      {
        name: 'Sports',
        description: 'Running and training',
        items: [
          retailStyle(
            'Running Shoes',
            'Mesh upper, EVA sole',
            2299,
            '640411',
            'RUN-MSH',
            ['Black', 'Blue'],
            MEN_SHOES,
          ),
        ],
      },
      {
        name: 'Care',
        description: 'Polish and insoles',
        items: [
          retailStyle(
            'Shoe Polish',
            'Black, 40 g',
            99,
            '340510',
            'POLISH',
            [],
            [],
          ),
          retailStyle(
            'Gel Insoles',
            'Cut to fit',
            199,
            '640690',
            'INSOLE-GEL',
            [],
            ['S', 'M', 'L'],
          ),
        ],
      },
    ],
  },
  'general-store': {
    label: 'General store',
    categories: [
      {
        name: 'Staples',
        description: 'Rice, atta, dal and sugar',
        items: [
          retailStyle(
            'Basmati Rice 1 kg',
            'Long grain',
            149,
            '100630',
            '',
            [],
            [],
          ),
          retailStyle(
            'Wheat Atta 5 kg',
            'Chakki fresh',
            279,
            '110100',
            '',
            [],
            [],
          ),
          retailStyle('Toor Dal 1 kg', 'Unpolished', 169, '071360', '', [], []),
          retailStyle('Sugar 1 kg', 'Refined', 49, '170199', '', [], []),
        ],
      },
      {
        name: 'Snacks and drinks',
        description: 'Biscuits, chips, noodles and tea',
        items: [
          retailStyle('Glucose Biscuits', 'Pack of 1', 10, '190531', '', [], []),
          retailStyle('Salted Chips', 'Small pack', 20, '200520', '', [], []),
          retailStyle('Instant Noodles', 'Single pack', 14, '190230', '', [], []),
          retailStyle('Tea 250 g', 'Assam blend', 140, '090230', '', [], []),
        ],
      },
      {
        name: 'Personal care',
        description: 'Soap, toothpaste and shampoo',
        items: [
          retailStyle('Bath Soap', '100 g bar', 40, '340111', '', [], []),
          retailStyle('Toothpaste 150 g', 'Fluoride', 99, '330610', '', [], []),
          retailStyle(
            'Shampoo 180 ml',
            'Everyday care',
            160,
            '330510',
            '',
            [],
            [],
          ),
        ],
      },
      {
        name: 'Household',
        description: 'Cleaning and laundry',
        items: [
          retailStyle(
            'Detergent Powder 1 kg',
            'For machine and hand wash',
            120,
            '340250',
            '',
            [],
            [],
          ),
          retailStyle('Dishwash Bar', '200 g', 30, '340250', '', [], []),
          retailStyle(
            'Floor Cleaner 1 L',
            'Pine fragrance',
            199,
            '340250',
            '',
            [],
            [],
          ),
        ],
      },
    ],
  },
};

/** QA ONB-2: the retail templates (a shop's only). */
export const RETAIL_TEMPLATE_KEYS: readonly string[] = [
  'apparel',
  'footwear',
  'general-store',
];

/** Get available template keys for a business type */
export function getTemplatesForBusinessType(businessType: string): string[] {
  switch (businessType) {
    case 'restaurant':
      return ['indian', 'italian', 'fast-food'];
    case 'cafe':
      return ['cafe', 'bakery'];
    case 'bar':
      return ['bar'];
    case 'salon':
      return ['salon'];
    case 'gym':
      return ['gym'];
    case 'bakery':
      return ['bakery'];
    case 'retail':
      return [...RETAIL_TEMPLATE_KEYS];
    default:
      // Unmapped types (food truck) get every food and service template;
      // the retail ones (variants, HSN) are a shop's only.
      return Object.keys(MENU_TEMPLATES).filter(
        (k) => !RETAIL_TEMPLATE_KEYS.includes(k),
      );
  }
}
