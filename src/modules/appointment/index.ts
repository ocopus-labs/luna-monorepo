export { AppointmentModule } from './appointment.module';
export { AppointmentService } from './appointment.service';
export { AppointmentController } from './appointment.controller';
export * from './dto';
export {
  generateSlots,
  InvalidSlotQueryError,
  SLOT_GRANULARITY_MINUTES,
  DEFAULT_SLOT_GRANULARITY_MINUTES,
} from './availability';
export type {
  Slot,
  SlotQuery,
  StaffAvailability,
  BusyBlock,
} from './availability';
