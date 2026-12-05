# Database schema (`port_sync`)

The source of truth is [`backend/src/db/schema.sql`](../backend/src/db/schema.sql).

| Table | Key columns |
|---|---|
| `ships` | ship_name, ship_code, eta, actual_arrival, departed_at, cargo_quantity, priority, length_m, beam_m, draft_m, status, assigned_dock_id |
| `docks` | dock_name, capacity (TEU), max_ship_length, max_draft, status, location, current_ship_id |
| `cranes` | crane_name, crane_type, capacity (t), health, status, current_dock_id, operating_hours |
| `vehicles` | vehicle_number, vehicle_type, capacity (t), fuel_level, health, status, current_location, maintenance_status |
| `drivers` | driver_code, driver_name, qualification, availability, duty_hours, assigned_vehicle_id, current_status |
| `containers` | container_number, booking_ref, ship_id, warehouse_id, cargo_type, container_type, teu, priority, weight, current_location, destination, status, transport_mode |
| `container_history` | container_id, status, location, note, created_at |
| `warehouses` | warehouse_code, warehouse_name, total_capacity, occupied_capacity, reserved_capacity, location, status |
| `allocations` | allocation_code, ship_id, dock_id, warehouse_id, reserved_units, estimated_start, estimated_completion, allocation_status, score, reasons, alternatives, created_at |
| `allocation_cranes`, `allocation_vehicles`, `allocation_drivers` | one row per assigned resource |
| `resource_reservations` | resource_type, resource_id, allocation_id or dispatch_code, start_time, end_time, status |
| `dispatches` | dispatch_code, container_id, transport_mode, destination, vehicle_id, driver_id, scheduled_departure, status |
| `gate_passes` | pass_number, dispatch_code, issued_by, issued_at |
| `maintenance` | equipment_id, equipment_type, maintenance_date, description, status |
| `events` | event_type, resource_type, resource_id, description, severity, timestamp |
| `users` | email, name, password_hash, role |

## Integrity rules

- A database `CHECK` prevents a warehouse from exceeding capacity.
- Every dock, crane, vehicle or driver assignment has a row in `resource_reservations`. Overlapping active slots for one resource are refused.
- Confirmation runs in a transaction with `SELECT … FOR UPDATE` on the resources, so two operators cannot reserve the same one.
- A dispatch is one row per container; rows share a `dispatch_code`.

## Seed data (simulated)

10 ships (3 approaching, 6 berthed, 1 departed), 8 docks (6 occupied), 15 cranes (3 in maintenance), 40 vehicles (5 unavailable), 45 drivers, 5 warehouses (W-02 at 92%), 500 containers (126 waiting), plus matching allocations, reservations, dispatches, maintenance records and events. Times are relative to the moment of seeding.

There is no migration tool. `npm run db:setup` creates missing tables only; after changing the schema, drop the database and seed again.
