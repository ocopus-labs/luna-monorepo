/**
 * @ocopus/ui — our own components on Bits UI, styled with the semantic tokens
 * in `@ocopus/ui/styles.css` (PRD 00 §13). No shadcn. Apps never use raw
 * interactive HTML controls; a missing primitive is added here with a story,
 * a unit test and an axe test.
 */
export { cn } from './utils';

// Icons (Solar via the registry; no Lucide)
export { default as Icon } from './icons/Icon.svelte';
export { ICON_REGISTRY, type IconName, type IconVariant } from './icons/registry';
// Brand marks for links to other services (Simple Icons, CC0; a sprite file).
export { default as BrandIcon } from './icons/BrandIcon.svelte';
export { BRAND_ICONS, type BrandIconName } from './icons/brand';

// Actions
export { default as Button, type ButtonProps } from './button/Button.svelte';
export { buttonVariants, type ButtonSize, type ButtonVariant } from './button/variants';
export { default as IconButton } from './icon-button/IconButton.svelte';
export { default as CopyButton } from './copy-button/CopyButton.svelte';

// Fields
export { Field, getFieldContext, mergeDescribedBy, type FieldContext } from './field';
export { default as Input, inputClass, type InputProps } from './input/Input.svelte';
export { default as PasswordInput } from './password-input/PasswordInput.svelte';
export { default as Checkbox } from './checkbox/Checkbox.svelte';
export { default as Textarea } from './textarea/Textarea.svelte';
export { default as Switch } from './switch/Switch.svelte';
export { default as OtpInput } from './otp-input/OtpInput.svelte';
export { default as RadioGroup, type RadioOption } from './radio-group/RadioGroup.svelte';
export { default as Select, type SelectOption } from './select/Select.svelte';
export { default as Combobox } from './combobox/Combobox.svelte';
export { default as TimeInput } from './time-input/TimeInput.svelte';
export { default as FileButton } from './file-button/FileButton.svelte';
export { default as MoneyInput, type MoneyInputProps } from './money-input/MoneyInput.svelte';
export { default as QuantityStepper } from './quantity-stepper/QuantityStepper.svelte';
export { default as PointsStepper } from './points-stepper/PointsStepper.svelte';
export { default as StarRating } from './rating/StarRating.svelte';
export { default as Stars } from './rating/Stars.svelte';
export { default as ThumbsToggle } from './rating/ThumbsToggle.svelte';
export {
  default as SegmentedControl,
  type SegmentOption,
} from './segmented-control/SegmentedControl.svelte';
export {
  finishMoneyInput,
  moneyMinorDigits,
  moneySymbol,
  moneyBelowZero,
  sanitizeMoneyInput,
} from './money-input/sanitize';

// Overlays
export { Dialog } from './dialog';
export { Sheet } from './sheet';
export { Popover } from './popover';
export { DropdownMenu } from './dropdown-menu';
export { default as Tooltip } from './tooltip/Tooltip.svelte';
export { default as ConfirmDialog } from './confirm-dialog/ConfirmDialog.svelte';

// Layout and navigation
export { Card } from './card';
export { Sidebar } from './sidebar';
export {
  default as BottomNav,
  MAX_BOTTOM_NAV_ITEMS,
  type BottomNavItem,
} from './bottom-nav/BottomNav.svelte';

export {
  default as Stepper,
  STEP_STATE_LABELS,
  type StepState,
  type StepperStep,
} from './stepper/Stepper.svelte';

// Data
export { Table } from './table';
export { createTable, mergeObjects } from './table/create-table.svelte';
// The TanStack Table pieces the app needs, re-exported so apps depend on
// `@ocopus/ui`, not on table-core directly.
export {
  getCoreRowModel,
  type ColumnDef,
  type ColumnFiltersState,
  type PaginationState,
  type Row,
  type RowSelectionState,
  type Table as TanStackTable,
  type SortingState,
  type TableState,
  type Updater,
  type VisibilityState,
} from '@tanstack/table-core';
export * from './data-table';
export { default as ReorderList } from './reorder-list/ReorderList.svelte';
export { default as Progress } from './progress/Progress.svelte';
export { default as Badge } from './badge/Badge.svelte';
export { default as Kbd } from './kbd/Kbd.svelte';
export { default as ItemTile, TILE_TONES, type TileTone } from './item-tile/ItemTile.svelte';
export { default as CategoryChip } from './category-chip/CategoryChip.svelte';
export { default as TenderTiles, type TenderOption } from './tender-tiles/TenderTiles.svelte';
export { default as Keypad, type KeypadKeyValue } from './keypad/Keypad.svelte';
export { default as OptionGroup, type OptionChoice } from './option-group/OptionGroup.svelte';
export { default as TableTile } from './table-tile/TableTile.svelte';
export { default as TillRail, type TillRailItem } from './till-rail/TillRail.svelte';
export { default as Avatar } from './avatar/Avatar.svelte';
export { default as Img } from './image/Img.svelte';
export { toImageSource, type ImageInput, type ImageSource } from './image/image-source';
export { default as QrCode } from './qr-code/QrCode.svelte';
export { qrMatrix } from './qr-code/matrix';
export { default as StatusBadge } from './badge/StatusBadge.svelte';
export { default as VegMark } from './veg-mark/VegMark.svelte';
export { badgeVariants, type BadgeTone } from './badge/variants';

// Feedback and state
export { default as Skeleton } from './skeleton/Skeleton.svelte';
export { default as Alert } from './alert/Alert.svelte';
export { default as Spinner } from './spinner/Spinner.svelte';
export { default as EmptyState } from './empty-state/EmptyState.svelte';
export { default as ErrorState } from './error-state/ErrorState.svelte';
export { default as OfflineScope } from './error-state/OfflineScope.svelte';
export {
  OFFLINE_NOT_SAVED,
  getOfflineView,
  setOfflineView,
  type OfflineView,
} from './error-state/offline-context';
export { default as Toaster } from './toast/Toaster.svelte';
export {
  toast,
  toastStore,
  type ToastItem,
  type ToastOptions,
  type ToastTone,
} from './toast/toast.svelte';

// Orders and the kitchen display (PRD 04)
export { default as PageTabs, type PageTab } from './page-tabs/PageTabs.svelte';
export { default as StatStrip, type Stat } from './stat-strip/StatStrip.svelte';
export { default as ActivityList, type ActivityEntry } from './activity-list/ActivityList.svelte';
export { default as LiveList, type LiveListItem } from './live-list/LiveList.svelte';
export { default as ConnectionIndicator } from './connection-indicator/ConnectionIndicator.svelte';
export {
  default as KitchenTicket,
  type TicketItem,
  type TicketSize,
} from './kitchen-ticket/KitchenTicket.svelte';
export { default as ItemStatusGlyph } from './kitchen-ticket/ItemStatusGlyph.svelte';
export {
  default as NumberBoard,
  type BoardNumber,
  type BoardOrientation,
  type BoardScale,
} from './number-board/NumberBoard.svelte';
export { default as SoundGate } from './sound-gate/SoundGate.svelte';

// Tables, reservations and waitlist (tables-brief §12)
export {
  default as FloorCanvas,
  type CanvasArea,
  type CanvasPatch,
} from './floor-canvas/FloorCanvas.svelte';
export {
  default as TableShape,
  type CanvasCall,
  type CanvasTable,
  type CanvasTone,
} from './floor-canvas/TableShape.svelte';
export { default as FixtureShape, type CanvasFixture } from './floor-canvas/FixtureShape.svelte';
export { default as SelectionHandles, type Handle } from './floor-canvas/SelectionHandles.svelte';
export { default as AlignmentGuides } from './floor-canvas/AlignmentGuides.svelte';
export {
  default as Timeline,
  type TimelineBar,
  type TimelineRow,
  type TimelineTone,
} from './timeline/Timeline.svelte';
export { default as DateStepper } from './date-stepper/DateStepper.svelte';

// Finance (finance-brief §6)
export { default as FigureStrip, type Figure } from './finance/FigureStrip.svelte';
export { default as PeriodStepper } from './finance/PeriodStepper.svelte';
export {
  default as LedgerTable,
  type LedgerColumns,
  type LedgerRow,
} from './finance/LedgerTable.svelte';
export {
  default as DenominationCounter,
  type DenominationRow,
} from './finance/DenominationCounter.svelte';
export {
  default as StatusTimeline,
  type StatusStep,
  type StatusStepTone,
} from './finance/StatusTimeline.svelte';

// Inventory (inventory-brief §5.4)
export {
  default as ToleranceVerdict,
  type ToleranceVerdictValue,
} from './inventory/ToleranceVerdict.svelte';

// Customers (customers-brief §5.2)
export { default as ConsentRow, type ConsentRowState } from './customers/ConsentRow.svelte';

// Chart tones (the charts themselves are the `@ocopus/ui/charts` entry, and
// their ECharts engine is a lazy chunk loaded only where a chart is drawn;
// see charts/NOTICE.md).
export { chartToneClass, type ChartTone } from './charts/tones';

// Assistant (assistant brief §5.0)
export { default as Composer } from './assistant/Composer.svelte';
export { default as MessageText } from './assistant/MessageText.svelte';
export {
  default as ToolSteps,
  toolStepStateWord,
  toolStepsSummary,
  type ToolStep,
  type ToolStepState,
} from './assistant/ToolSteps.svelte';
export {
  default as ApprovalCard,
  approveLabel,
  type ApprovalDetail,
  type ApprovalState,
} from './assistant/ApprovalCard.svelte';
export { default as EnvelopeView } from './assistant/EnvelopeView.svelte';
export { default as UsageMeter, usageHeadline, usageTone } from './assistant/UsageMeter.svelte';
export {
  formatValue,
  readPath,
  toEnvelope,
  type Envelope,
  type EnvelopeColumn,
  type FormatContext,
  type ValueFormat,
} from './assistant/envelope';
export { parseMarkdown, safeHref, type Block, type Inline } from './assistant/markdown';

// Page archetypes (UI-1 drafts; docs/frontend/design/archetypes.md)
export * from './page';
