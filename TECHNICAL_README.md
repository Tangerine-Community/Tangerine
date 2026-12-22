# Tangerine Technical Documentation

Welcome to the Tangerine codebase! This document serves as a technical guide for developers and AI agents to understand the project structure, technology stack, and development workflow.

## 🏗 Codebase Organization

Tangerine is organized into several key components, primarily within this repository, but it also relies on sibling packages for form management.


### Main Components
- **`client/`**: The core device application. It is a cross-platform app designed for data collection.
- **`editor/`**: The web-based form editor used to design assessments and surveys.
- **`server/`**: The NestJS-based backend which handles data synchronization, user management, and reporting.
- **`online-survey-app/`**: A specialized web application for conducting surveys online.
- **`tangerine-preview/`**: A preview environment for testing forms and configurations.

### Sibling Packages
Tangerine depends on two critical npm packages whose code is maintained in sibling directories. Both are built as **Web Components** using the **Polymer** library and use **Redux** for state management.

- **`tangy-form`** ([GitHub](https://github.com/Tangerine-Community/tangy-form)): 
  - **Purpose**: The core rendering engine for multipage, logic-driven forms.
  - **Architecture**: Framework-agnostic Custom Elements. It manages form state, validation, and conditional logic (`tangy-if`, `valid-if`).
  - **Key Features**: Supports complex inputs like GPS, nested groups, and multipage navigation. It is designed to be offline-first and highly performant on low-end devices.
- **`tangy-form-editor`** ([GitHub](https://github.com/Tangerine-Community/tangy-form-editor)):
  - **Purpose**: A visual, browser-based editor for creating and modifying `tangy-form` configurations.
  - **Architecture**: A Web Component that wraps around a `tangy-form` instance to provide real-time editing capabilities.
  - **Key Features**: Drag-and-drop-like editing, property inspectors for inputs, and HTML-based form definition updates via a `change` event.

In development, these are often linked via volume mounts (e.g., in `develop-tangy-form-libs.sh`) to allow for simultaneous development across the ecosystem.

---

## 🛠 Technology Stack

### Frontend
- **Framework**: Angular 9.
- **Local Storage**: PouchDB. On mobile devices, this uses the **SQLite** adapter via Cordova for robust data persistence.
- **UI Components**: Primarily custom components and some Polymer/Web Components integration.

### Backend
- **Framework**: NestJS (Node.js).
- **Primary Database**: **CouchDB**. This is the source of truth for all data and handles multi-master replication with devices.
- **Optional Database**: **MySQL**. Used by some modules for advanced reporting and specific data processing tasks.

### Mobile & Web Deployment
- **APK (Android)**: Built using **Cordova**. See `client/android-tools`.
- **PWA (Progressive Web App)**: Supported for offline-capable web deployment. See `client/pwa-tools`.

---

## 🧩 Modules & Features

Tangerine's functionality can be extended through a modular system. Modules are activated via the `T_MODULES` environment variable and can hook into core processes (like group creation or data processing).

### Key Modules

- **Teach (formerly `class`)**: 
  - **Purpose**: Designed for classroom environments to track student attendance, grades, and progress.
  - **Landing Page**: The app redirects to a specialized **Dashboard** (`/dashboard`).
  - **Logic**: Implements hooks to copy classroom-specific form templates and manage student registration data.
- **Case Management (`case`)**:
  - **Purpose**: A comprehensive system for managing long-term "cases" rather than one-off surveys. Ideal for longitudinal studies or patient tracking.
  - **Landing Page**: Uses specialized views like **Case Home** (`/case-home`) or specific case profiles (`/case/:id`).
  - **Logic**: Handles complex relationships between participants, events, and forms.
- **Sync 2 (`sync-protocol-2`)**:
  - **Purpose**: An advanced synchronization protocol that improves upon the original CouchDB sync by adding better device-level tracking and conflict resolution.
  - **Data**: Creates specialized `-devices` databases for each group.
- **Logstash**:
  - **Purpose**: A backend-heavy module that processes raw CouchDB form responses into a "flat" structure suitable for analytics tools like ELK (Elasticsearch, Logstash, Kibana).
  - **Data**: Automates the generation of `-logstash` databases containing flattened records.
- **MySQL**:
  - **Purpose**: Enables relational data storage alongside CouchDB. Primarily used for complex reporting, data aggregation, and integration with third-party SQL-based tools.
  - **Logic**: Synchronizes data from CouchDB into MySQL tables in real-time or via batch processes.
- **Synapse**:
  - **Purpose**: A data pipeline module for sanitizing and preparing data for external sharing.
  - **Features**: Supports PII (Personally Identifiable Information) removal and generates sanitized versions of datasets.

---

## 🚀 Key Features & Logic

### 📊 CSV Export
The logic for generating CSV datasets from CouchDB data is located in:
- `server/src/scripts/generate-csv/`
- `server/src/scripts/generate-csv-data-set/`

### 🏗 Builders (APK & PWA)
Automated build and release scripts are found in the server's script directory:
- `server/src/scripts/release-apk.sh`
- `server/src/scripts/release-pwa.sh`

### 📈 Reporting Engine
Data processing and reporting workers reside in:
- `server/src/reporting/`
- `server/src/reporting/reporting-worker.js`: Handles background data processing.

---

## 💻 Development Workflow

### Starting the Environment
- **Standard Development**: Run `./develop.sh` in the root directory. This starts the Docker-based environment including CouchDB.
- **Developing with Sibling Libraries**: Use `./develop-tangy-form-libs.sh` if you are also making changes to `tangy-form` or `tangy-form-editor`.

### Configuration
Most environment configurations are managed via `config.defaults.sh` (copy to `config.sh` for customization).

---

## 📖 Existing Documentation
The `docs/` folder contains a wealth of detailed information:
- **[`docs/developer/`](file:///d:/TC%20org/Tangerine/docs/developer/)**: Deep dives into data structures, syncing, debugging, and bootstrapping.
- **[`docs/system-administrator/`](file:///d:/TC%20org/Tangerine/docs/system-administrator/)**: Information on deployment and server management.

### Recommended Reading for Developers:
- `docs/developer/how-tangerine-is-built.md`
- `docs/developer/data-structures.md`
- `docs/developer/sync-sessions.md`

---

## 🚀 The Tangerine v4 Upgrade Path

Tangerine v4 represents an intermediate evolutionary step for the platform. It introduces better Docker containerization, split microservices, and an upgrade to an intermediate Angular version (v12 or v14). 

The community's roadmap is sequenced to first consolidate the codebase onto v4, and *then* execute the major modernization phase to the latest technologies.

### Phase 1: Consolidation onto v4 (Near Term)
This phase addresses the "low-hanging fruit" where there is less churn but requires heavy testing (estimated 200-300 hours).
1.  **Server Upgrade**: Upgrade Node and all packages in the `server` component.
2.  **Editor Backend Upgrade**: Upgrade Node and all packages in the `editor` (backend) component.
3.  **v3 Finalization**: Final QA and release of v3.32.2.
4.  **Merge**: Merge all final changes from v3.32.2 into the v4.2.0 branch.
5.  **Phase Out**: Phase out installation of Tangerine v3.

### Phase 2: Deep Modernization (Over Time)
Once the codebase is consolidated on v4, the complex work of upgrading interwoven UI components and legacy form engines begins. This requires uninterrupted, dedicated resources.
1.  **Editor UI Upgrade**: Upgrade from Angular 12/14 to the latest Angular version and update all packages.
2.  **Client UI Upgrade**: Upgrade to the latest Angular version and update all packages.
3.  **Online Survey Upgrade**: Upgrade to the latest Angular version and update all packages.
4.  **Form Engine Migration**: Shift `tangy-form` and `tangy-form-editor` away from the deprecated Polymer library to use **Lit** or skip directly to Material Design components.
5.  **API Shift**: Phase out the use of server scripts in favor of standardized APIs.

*Developers should first focus on completing the v3 to v4 merge and backend package updates before attempting to rewrite the UI in modern Angular or Lit.*

---

*This document is a living guide. Please update it as the architecture evolves.*
