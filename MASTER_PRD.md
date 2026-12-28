Master PRD — Network Administrator

Project owner: Anthropic Duet
Last reported baseline: v0.3.0 — verify current status
Target: Complete nine-module Network Administrator
Architecture: WASM-first
Deployment: Android APK and functional Web/PWA

Repository:
https://github.com/Jalam1001/network-administrator

Web application:
https://jalam1001.github.io/network-administrator/

Releases:
https://github.com/Jalam1001/network-administrator/releases

0. Mandatory Initial Audit and Resumption

Before implementing anything, thoroughly examine the existing project.

Inspect:

- Current GitHub repository.
- Source code and architecture.
- Commit history, branches and release tags.
- Previously implemented functionality.
- Existing Android APK releases.
- Current web application.
- Earlier WASM implementations.
- Automated tests and CI/CD infrastructure.
- Documentation and previous development decisions.
- Known defects and incomplete functionality.

Evaluate the current implementation against every requirement in this master PRD.

Classify each requirement as:

- Completed and verified.
- Implemented but not verified.
- Partially implemented.
- Not implemented.
- Blocked by technical limitations.

Produce a concise gap analysis identifying what has already been accomplished and what remains.

Reuse existing working code, tests, infrastructure and documentation wherever possible.

Do not restart the project, rebuild working components unnecessarily or repeat completed development.

Determine the earliest incomplete development phase and resume from that point. If a phase is partially completed, implement only its outstanding requirements.

Previously completed phases may be recognized as complete only when supported by verification evidence and existing human approval. Otherwise, request approval before advancing.

Repeat this status assessment whenever development resumes in a new session. Use the persistent project documentation rather than relying exclusively on conversation history.

The governing principle is audit, verify, reuse and resume.

1. Project Objective

Develop a comprehensive, portable, resource-efficient network administration application for personal computers, mobile devices, local networks, VPNs and future AIoT devices.

Implement maximum functionality in WebAssembly, maintaining a common application core and user interface across the Android APK and web application.

2. Mandatory Development Protocol

This is the master PRD governing the entire project.

Implement one development phase at a time, beginning at the appropriate point established by the initial audit.

At the conclusion of each phase:

1. Complete outstanding implementation.
2. Execute automated tests.
3. Resolve identified defects.
4. Run regression tests against previously completed modules.
5. Commit source code to GitHub.
6. Publish a versioned Android APK.
7. Deploy the updated functional web application.
8. Provide direct working URLs.
9. Present verification results and known limitations.
10. Provide instructions for human verification.
11. Stop and request human approval.

Do not begin the next phase without explicit human approval.

If human verification identifies problems, correct them within the current phase before proceeding.

Maintain a persistent PROJECT_STATUS.md file containing:

- Current development status.
- Completed phases.
- Partially completed phases.
- Pending phases.
- Architectural decisions.
- Test results.
- Outstanding issues.
- Human approval status.
- Exact next development task.

Update this document after every significant development milestone.

Do not repeatedly request a new PRD. This document governs all phases.

3. Mandatory Architecture

- Maximum implementation in Rust compiled to WASM.
- Common WASM application core for Android APK and web application.
- Shared user interface wherever technically feasible.
- Minimal platform-specific host adapters.
- Native Android code restricted to essential operating-system capabilities.
- Browser networking restrictions addressed through an optional local network agent.
- No duplicated computational logic across platforms.
- Offline-capable operation.
- No mandatory cloud infrastructure.
- No LLM dependency.
- No API or token costs.
- No root requirement for standard functionality.
- Preserve application ID and signing compatibility.
- Support future Windows, Linux and embedded AIoT deployments.

Do not remove working functionality to achieve architectural uniformity.

Document every capability requiring non-WASM code and explain the technical reason.

4. Development Phases

The following phases define the complete development roadmap. Actual implementation must begin at the appropriate point determined by the initial audit.

Release numbers are planned targets. Verify existing release tags before assigning new version numbers.

Phase 1 — WASM Architecture Restoration

Target release: v0.4.0

Recover reusable WASM and web components from earlier releases.

Restore the functional web application and PWA.

Migrate the existing Network Discovery module to the shared WASM-first architecture without losing functionality.

Preserve all existing discovery methods, permissions, range validation, saved results and device information.

Verify APK upgrade compatibility.

Test on Android emulators and prepare physical-device verification.

Acceptance: Existing Network Discovery functionality works through the restored architecture, with documented platform limitations.

STOP FOR APPROVAL.

Phase 2 — Network Topology

Target release: v0.5.0

Implement interactive visualization of discovered network devices.

Include:

- Scanning device and gateway.
- Discovered devices.
- Network interfaces and subnets.
- Accessible VPN peers.
- Zooming, panning and device selection.
- Detailed device properties.
- Saved topology snapshots.
- Topology comparison.
- SVG, JSON and HTML exports.

Distinguish verified connections from inferred relationships.

Do not fabricate physical network connections.

STOP FOR APPROVAL.

Phase 3 — Device Inventory

Target release: v0.6.0

Implement persistent network device inventory.

Include:

- IP and MAC addresses.
- Hostnames and manufacturers.
- Device classification.
- Network interface and subnet.
- First and last detected timestamps.
- Online and offline status.
- Device labels and user notes.
- Search, filtering and sorting.
- Historical device records.
- New-device detection.
- CSV, JSON and HTML exports.

Clearly distinguish verified, inferred and unavailable information.

STOP FOR APPROVAL.

Phase 4 — Network Diagnostics

Target release: v0.7.0

Implement diagnostic utilities.

Include:

- Connectivity testing.
- Ping and latency measurement.
- Packet-loss measurement.
- Traceroute where supported.
- DNS lookup and resolution testing.
- Gateway reachability.
- Internet connectivity verification.
- TCP connectivity testing.
- Local network throughput testing.
- Historical diagnostic results.
- Diagnostic report generation.

Distinguish local network performance from internet performance.

STOP FOR APPROVAL.

Phase 5 — Remote Administration

Target release: v0.8.0

Implement authorized remote administration capabilities.

Include:

- SSH connectivity.
- Saved connection profiles.
- Remote terminal access.
- SFTP file operations.
- Remote system information.
- User-defined administrative commands.
- Connection history.
- Secure credential storage.
- SSH host-key verification.

Require explicit authorization and authentication.

Do not store credentials in plaintext.

Do not execute destructive administrative operations without explicit confirmation.

STOP FOR APPROVAL.

Phase 6 — Service Monitoring

Target release: v0.9.0

Implement monitoring of explicitly configured network services.

Include:

- HTTP and HTTPS availability.
- TCP service availability.
- SSH service status.
- DNS service status.
- Response time.
- Service uptime history.
- Configurable monitoring intervals.
- Local notifications.
- Service status dashboard.
- Historical reports.

Monitor only authorized devices and services.

STOP FOR APPROVAL.

Phase 7 — Resource Monitoring

Target release: v0.10.0

Implement local and authorized remote resource monitoring.

Include:

- CPU utilization.
- Memory utilization.
- Storage capacity and utilization.
- Network throughput.
- System uptime.
- Temperature where accessible.
- Historical resource measurements.
- Interactive performance graphs.
- Configurable thresholds and notifications.

Use authenticated SSH, supported management protocols or optional lightweight host agents where necessary.

Do not fabricate unavailable system metrics.

STOP FOR APPROVAL.

Phase 8 — VPN Management and Monitoring

Target release: v0.11.0

Implement VPN awareness and monitoring.

Prioritize compatibility with NetBird and WireGuard.

Include:

- VPN interface identification.
- Accessible peer discovery.
- Peer connectivity status.
- Peer latency.
- VPN routing information where accessible.
- VPN network topology.
- VPN diagnostic utilities.
- Connection profiles.
- Integration with installed VPN applications where supported.

Do not replace an existing VPN implementation unnecessarily.

Respect Android VPN permissions and operating-system restrictions.

STOP FOR APPROVAL.

Phase 9 — Settings and System Integration

Target release: v0.12.0

Complete the Settings module and integrate all functional modules.

Include:

- Application preferences.
- Network configuration profiles.
- Scan parameters.
- Monitoring intervals.
- Notification preferences.
- Permission management.
- Data retention policies.
- Backup and restore.
- Import and export.
- Resource usage controls.
- Appearance and accessibility.
- Application diagnostics.
- Version and architecture information.

Ensure consistent navigation, data sharing and interoperability across all nine modules.

STOP FOR APPROVAL.

Phase 10 — Final Integration and Production Release

Target release: v1.0.0

Perform comprehensive system verification.

Include:

- Full functional integration testing.
- Regression testing.
- Cross-platform consistency testing.
- Security review.
- Performance optimization.
- APK size optimization.
- WASM binary optimization.
- Battery consumption evaluation.
- Physical-device verification.
- Real local-network verification.
- VPN verification.
- Documentation completion.
- Installation and upgrade testing.

Publish the production-ready Android APK, functional web application, PWA and complete source code.

STOP FOR FINAL APPROVAL.

5. Target Verification Environment

Prepare testing procedures for:

- Samsung Galaxy S26.
- OnePlus 8 Pro.
- Samsung Galaxy Tab A9.
- Windows 10.
- Ubuntu WSL2.
- Kali Linux.
- NetBird-connected devices.
- Local Wi-Fi and Ethernet networks.

Clearly distinguish automated tests, emulator tests and actual physical-device tests.

Never claim testing that was not performed.

6. Performance and Architecture Metrics

At every release, report:

- APK size.
- WASM binary size.
- Percentage of application logic implemented in WASM, with measurement methodology.
- Platform-specific code size and purpose.
- Application startup time.
- Execution time for major operations.
- Memory consumption.
- CPU utilization.
- Battery consumption where measurable.
- Functional differences between APK and web application.
- Automated test results.
- Regression test results.

Maintain cumulative performance records across releases.

Reuse existing performance measurements as historical baselines where reliable evidence is available.

7. Security and Privacy

- Operate exclusively on authorized networks and devices.
- Use minimal permissions.
- Protect authentication credentials.
- Keep user data local by default.
- Validate all network inputs.
- Apply bounded concurrency and timeouts.
- Provide cancellation for long-running operations.
- Avoid uncontrolled network scanning.
- Clearly document security and platform limitations.

8. Required Deliverables at Every Phase

- Updated GitHub repository.
- Versioned Android APK.
- Updated functional web application and PWA.
- Compiled WASM binaries.
- Complete source code.
- Automated tests.
- Reproducible build instructions.
- Verification report.
- Release notes.
- Updated PROJECT_STATUS.md.
- Direct working installation and application URLs.

9. Project Governance

Preserve the existing nine-module names and numbering.

Do not introduce unrelated features.

Do not silently change architectural decisions.

Do not duplicate completed work.

Do not skip incomplete development phases.

Do not proceed beyond an approval checkpoint.

If technical limitations prevent implementation of a requirement, document the limitation, available alternatives and recommended resolution.

The governing principle is maximum portable WASM implementation with minimum platform-specific code.

10. Execution Directive

Save this master PRD in the repository as MASTER_PRD.md.

Begin by conducting the mandatory initial audit.

Establish the actual current development status, identify completed and incomplete requirements, and update PROJECT_STATUS.md.

Resume development from the earliest incomplete phase, subject to existing approval checkpoints.

Complete only that phase, including implementation, testing, documentation and release.

Then stop and provide the APK and web application URLs, verification results and instructions for human testing.

Wait for explicit approval before proceeding to the next phase.

Continue using this same master PRD until the entire project is completed.

Do not require a new PRD at each phase.

Begin now.
