CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(190) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  role ENUM('admin','operator','viewer') NOT NULL DEFAULT 'viewer',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS docks (
  id INT AUTO_INCREMENT PRIMARY KEY,
  dock_name VARCHAR(40) NOT NULL UNIQUE,
  capacity INT NOT NULL,
  max_ship_length DECIMAL(6,1) NOT NULL,
  max_draft DECIMAL(4,1) NOT NULL,
  status ENUM('available','reserved','occupied','maintenance','blocked') NOT NULL DEFAULT 'available',
  location VARCHAR(80) NOT NULL,
  current_ship_id INT NULL
);

CREATE TABLE IF NOT EXISTS ships (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ship_name VARCHAR(120) NOT NULL,
  ship_code VARCHAR(40) NOT NULL UNIQUE,
  eta DATETIME NOT NULL,
  actual_arrival DATETIME NULL,
  departed_at DATETIME NULL,
  delay_minutes INT NOT NULL DEFAULT 0,
  cargo_quantity INT NOT NULL,
  priority ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
  length_m DECIMAL(6,1) NOT NULL,
  beam_m DECIMAL(5,1) NOT NULL,
  draft_m DECIMAL(4,1) NOT NULL,
  destination VARCHAR(120) NULL,
  status ENUM('approaching','arrived','berthed','departed') NOT NULL DEFAULT 'approaching',
  assigned_dock_id INT NULL,
  CONSTRAINT chk_ship_cargo CHECK (cargo_quantity > 0),
  CONSTRAINT fk_ship_dock FOREIGN KEY (assigned_dock_id) REFERENCES docks(id)
);

ALTER TABLE docks ADD CONSTRAINT fk_dock_ship FOREIGN KEY (current_ship_id) REFERENCES ships(id);

CREATE TABLE IF NOT EXISTS cranes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  crane_name VARCHAR(40) NOT NULL UNIQUE,
  crane_type VARCHAR(20) NOT NULL,
  capacity DECIMAL(6,1) NOT NULL,
  health TINYINT UNSIGNED NOT NULL,
  status ENUM('available','reserved','busy','maintenance','offline') NOT NULL DEFAULT 'available',
  current_dock_id INT NULL,
  operating_hours INT NOT NULL DEFAULT 0,
  CONSTRAINT chk_crane_health CHECK (health <= 100),
  CONSTRAINT fk_crane_dock FOREIGN KEY (current_dock_id) REFERENCES docks(id)
);

CREATE TABLE IF NOT EXISTS vehicles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  vehicle_number VARCHAR(40) NOT NULL UNIQUE,
  vehicle_type VARCHAR(40) NOT NULL,
  capacity DECIMAL(6,1) NOT NULL,
  fuel_level TINYINT UNSIGNED NOT NULL,
  health TINYINT UNSIGNED NOT NULL,
  status ENUM('available','reserved','busy','maintenance','offline') NOT NULL DEFAULT 'available',
  current_location VARCHAR(80) NOT NULL,
  maintenance_status ENUM('ok','due','in_service') NOT NULL DEFAULT 'ok',
  CONSTRAINT chk_vehicle_fuel CHECK (fuel_level <= 100),
  CONSTRAINT chk_vehicle_health CHECK (health <= 100)
);

CREATE TABLE IF NOT EXISTS drivers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  driver_code VARCHAR(40) NOT NULL UNIQUE,
  driver_name VARCHAR(120) NOT NULL,
  qualification VARCHAR(60) NOT NULL,
  availability BOOLEAN NOT NULL DEFAULT TRUE,
  duty_hours DECIMAL(4,1) NOT NULL DEFAULT 0,
  assigned_vehicle_id INT NULL,
  current_status ENUM('available','reserved','busy','off_duty') NOT NULL DEFAULT 'available',
  CONSTRAINT fk_driver_vehicle FOREIGN KEY (assigned_vehicle_id) REFERENCES vehicles(id)
);

CREATE TABLE IF NOT EXISTS warehouses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  warehouse_code VARCHAR(40) NOT NULL UNIQUE,
  warehouse_name VARCHAR(120) NOT NULL,
  total_capacity INT NOT NULL,
  occupied_capacity INT NOT NULL DEFAULT 0,
  reserved_capacity INT NOT NULL DEFAULT 0,
  location VARCHAR(80) NOT NULL,
  status ENUM('operational','closed') NOT NULL DEFAULT 'operational',
  CONSTRAINT chk_warehouse_capacity CHECK (occupied_capacity >= 0 AND reserved_capacity >= 0 AND occupied_capacity + reserved_capacity <= total_capacity)
);

CREATE TABLE IF NOT EXISTS containers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  container_number VARCHAR(40) NOT NULL UNIQUE,
  booking_ref VARCHAR(40) NOT NULL,
  ship_id INT NULL,
  warehouse_id INT NULL,
  cargo_type VARCHAR(80) NOT NULL,
  container_type VARCHAR(20) NOT NULL,
  teu TINYINT UNSIGNED NOT NULL DEFAULT 1,
  priority ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
  weight DECIMAL(6,2) NOT NULL,
  current_location VARCHAR(80) NOT NULL,
  destination VARCHAR(120) NOT NULL,
  status ENUM('waiting_queue','allocated','loading','in_transit','warehouse','dispatch','delivered') NOT NULL DEFAULT 'waiting_queue',
  transport_mode ENUM('road','rail') NULL,
  INDEX idx_container_status (status),
  CONSTRAINT fk_container_ship FOREIGN KEY (ship_id) REFERENCES ships(id),
  CONSTRAINT fk_container_warehouse FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
);

CREATE TABLE IF NOT EXISTS container_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  container_id INT NOT NULL,
  status VARCHAR(30) NOT NULL,
  location VARCHAR(80) NOT NULL,
  note VARCHAR(255) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_history_container FOREIGN KEY (container_id) REFERENCES containers(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS allocations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  allocation_code VARCHAR(40) NOT NULL UNIQUE,
  ship_id INT NOT NULL,
  dock_id INT NOT NULL,
  warehouse_id INT NULL,
  reserved_units INT NOT NULL DEFAULT 0,
  estimated_start DATETIME NOT NULL,
  estimated_completion DATETIME NOT NULL,
  allocation_status ENUM('recommended','confirmed','needs_attention','completed','cancelled','rejected') NOT NULL DEFAULT 'recommended',
  score DECIMAL(5,2) NULL,
  reasons JSON NULL,
  alternatives JSON NULL,
  created_by INT NULL,
  confirmed_by INT NULL,
  confirmed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_alloc_ship FOREIGN KEY (ship_id) REFERENCES ships(id),
  CONSTRAINT fk_alloc_dock FOREIGN KEY (dock_id) REFERENCES docks(id),
  CONSTRAINT fk_alloc_warehouse FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
);

CREATE TABLE IF NOT EXISTS allocation_cranes (
  allocation_id INT NOT NULL,
  crane_id INT NOT NULL,
  PRIMARY KEY (allocation_id, crane_id),
  CONSTRAINT fk_ac_alloc FOREIGN KEY (allocation_id) REFERENCES allocations(id) ON DELETE CASCADE,
  CONSTRAINT fk_ac_crane FOREIGN KEY (crane_id) REFERENCES cranes(id)
);

CREATE TABLE IF NOT EXISTS allocation_vehicles (
  allocation_id INT NOT NULL,
  vehicle_id INT NOT NULL,
  PRIMARY KEY (allocation_id, vehicle_id),
  CONSTRAINT fk_av_alloc FOREIGN KEY (allocation_id) REFERENCES allocations(id) ON DELETE CASCADE,
  CONSTRAINT fk_av_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles(id)
);

CREATE TABLE IF NOT EXISTS allocation_drivers (
  allocation_id INT NOT NULL,
  driver_id INT NOT NULL,
  PRIMARY KEY (allocation_id, driver_id),
  CONSTRAINT fk_ad_alloc FOREIGN KEY (allocation_id) REFERENCES allocations(id) ON DELETE CASCADE,
  CONSTRAINT fk_ad_driver FOREIGN KEY (driver_id) REFERENCES drivers(id)
);

CREATE TABLE IF NOT EXISTS dispatches (
  id INT AUTO_INCREMENT PRIMARY KEY,
  dispatch_code VARCHAR(40) NOT NULL,
  container_id INT NOT NULL,
  transport_mode ENUM('road','rail') NOT NULL,
  destination VARCHAR(120) NOT NULL,
  vehicle_id INT NULL,
  driver_id INT NULL,
  scheduled_departure DATETIME NOT NULL,
  departed_at DATETIME NULL,
  delivered_at DATETIME NULL,
  status ENUM('scheduled','loading','in_transit','delivered','cancelled') NOT NULL DEFAULT 'scheduled',
  UNIQUE KEY uq_dispatch_container (dispatch_code, container_id),
  CONSTRAINT fk_dispatch_container FOREIGN KEY (container_id) REFERENCES containers(id),
  CONSTRAINT fk_dispatch_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
  CONSTRAINT fk_dispatch_driver FOREIGN KEY (driver_id) REFERENCES drivers(id)
);

CREATE TABLE IF NOT EXISTS gate_passes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  pass_number VARCHAR(40) NOT NULL UNIQUE,
  dispatch_code VARCHAR(40) NOT NULL UNIQUE,
  issued_by INT NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per resource per time slot. Every double-booking check reads this table.
CREATE TABLE IF NOT EXISTS resource_reservations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  resource_type ENUM('dock','crane','vehicle','driver') NOT NULL,
  resource_id INT NOT NULL,
  allocation_id INT NULL,
  dispatch_code VARCHAR(40) NULL,
  start_time DATETIME NOT NULL,
  end_time DATETIME NOT NULL,
  status ENUM('active','released') NOT NULL DEFAULT 'active',
  INDEX idx_reservation_slot (resource_type, resource_id, status, start_time, end_time),
  INDEX idx_reservation_alloc (allocation_id),
  INDEX idx_reservation_dispatch (dispatch_code),
  CONSTRAINT chk_reservation_slot CHECK (end_time > start_time),
  CONSTRAINT fk_reservation_alloc FOREIGN KEY (allocation_id) REFERENCES allocations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS maintenance (
  id INT AUTO_INCREMENT PRIMARY KEY,
  equipment_id INT NOT NULL,
  equipment_type ENUM('crane','vehicle','dock') NOT NULL,
  maintenance_date DATETIME NOT NULL,
  description VARCHAR(255) NOT NULL,
  status ENUM('scheduled','in_progress','completed') NOT NULL DEFAULT 'scheduled'
);

CREATE TABLE IF NOT EXISTS events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  event_type VARCHAR(60) NOT NULL,
  resource_type VARCHAR(30) NULL,
  resource_id VARCHAR(40) NULL,
  description VARCHAR(500) NOT NULL,
  severity ENUM('info','warning','critical') NOT NULL DEFAULT 'info',
  `timestamp` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_event_time (`timestamp`),
  INDEX idx_event_resource (resource_type, resource_id)
);
