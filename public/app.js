const tableBody = document.querySelector("#sensor-table-body");
const alertTableBody = document.querySelector("#alert-table-body");
const alertStatusFilter = document.querySelector("#alert-status-filter");
const alertRefreshButton = document.querySelector("#refresh-alerts-button");
const emptyState = document.querySelector("#empty-state");
const emptyTitle = document.querySelector("#empty-title");
const emptyCopy = document.querySelector("#empty-copy");
const dialog = document.querySelector("#sensor-dialog");
const form = document.querySelector("#sensor-form");
const formError = document.querySelector("#form-error");
const simulatorDialog = document.querySelector("#simulator-dialog");
const simulatorSensorList = document.querySelector("#simulator-sensor-list");
const simulationLog = document.querySelector("#simulation-log");
const searchInput = document.querySelector("#search-input");
const statusFilter = document.querySelector("#status-filter");
const refreshButton = document.querySelector("#refresh-button");
const latestTypeFilter = document.querySelector("#latest-type-filter");
const latestSensorSelect = document.querySelector("#latest-sensor-select");
const latestRefreshButton = document.querySelector("#latest-refresh-button");
const historySensorSelect = document.querySelector("#history-sensor-select");
const historyForm = document.querySelector("#history-filter-form");
const historySearchButton = document.querySelector("#history-search-button");
const sensorsById = new Map();
const selectedSimulatorIds = new Set();
const simulationResults = new Map();
const recentSimulationLog = [];
let sensors = [];
let editingId = null;
let toastTimeout;
let simulationTimer = null;
let simulationRefreshTimer = null;
let simulationSending = false;
let simulationSuccessCount = 0;
let simulatorSelectionInitialized = false;
let realtimeSocket;
let realtimeReconnectDelay = 1000;
let realtimeReconnectTimer;
let latestReadingRequestId = 0;
let historyRequestId = 0;
let historyCurrentPage = 0;
let historyReadings = [];
let historyLoading = false;
const receivedAlertEventIds = new Set();

const icons = {
  sensor: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="4" width="14" height="16" rx="3"/><path d="M9 8h6m-6 4h6m-6 4h3"/></svg>',
  location: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>',
  delete: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18m-2 0-.9 14H5.9L5 6m4 0V4h6v2m-5 4v6m4-6v6"/></svg>',
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function showToast(message, isError = false) {
  const region = document.querySelector("#toast-region");
  const toast = document.createElement("div");
  toast.className = `toast${isError ? " error" : ""}`;
  toast.textContent = message;
  region.replaceChildren(toast);
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.remove(), 3500);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || `Yêu cầu thất bại (${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}

function renderSummary() {
  const onlineCount = sensors.filter((sensor) => sensor.status === "online").length;
  const typeCount = new Set(sensors.map((sensor) => sensor.type.toLocaleLowerCase())).size;
  document.querySelector("#total-count").textContent = sensors.length;
  document.querySelector("#online-count").textContent = onlineCount;
  document.querySelector("#offline-count").textContent = sensors.length - onlineCount;
  document.querySelector("#type-count").textContent = typeCount;
  document.querySelector("#nav-count").textContent = sensors.length;
  document.querySelector("#panel-count").textContent = sensors.length;
}

function formatThreshold(sensor) {
  const { minThreshold, maxThreshold, unit } = sensor;
  if (minThreshold === null && maxThreshold === null) return '<span class="threshold-unset">Chưa thiết lập</span>';
  const lower = minThreshold === null ? "—" : `<strong>${escapeHtml(minThreshold)}</strong>`;
  const upper = maxThreshold === null ? "—" : `<strong>${escapeHtml(maxThreshold)}</strong>`;
  return `<span class="threshold-value">${lower}<span class="threshold-unit">–</span>${upper}<span class="threshold-unit">${escapeHtml(unit)}</span></span>`;
}

function renderRows() {
  const query = searchInput.value.trim().toLocaleLowerCase();
  const selectedStatus = statusFilter.value;
  const visibleSensors = sensors.filter((sensor) => {
    const matchesQuery = [sensor.name, sensor.code, sensor.type, sensor.location]
      .some((value) => value.toLocaleLowerCase().includes(query));
    return matchesQuery && (selectedStatus === "all" || sensor.status === selectedStatus);
  });

  tableBody.innerHTML = visibleSensors.map((sensor) => `
    <tr>
      <td><div class="sensor-identity"><span class="sensor-avatar">${icons.sensor}</span><span><span class="sensor-name">${escapeHtml(sensor.name)}</span><span class="sensor-code">${escapeHtml(sensor.code)}</span></span></div></td>
      <td><span class="type-cell">${escapeHtml(sensor.type)}</span><span class="unit-label">(${escapeHtml(sensor.unit)})</span></td>
      <td><span class="location-cell">${icons.location}${escapeHtml(sensor.location)}</span></td>
      <td>${formatThreshold(sensor)}</td>
      <td><span class="status-pill status-${sensor.status}">${sensor.status === "online" ? "Trực tuyến" : "Ngoại tuyến"}</span></td>
      <td><div class="row-actions">
        <button class="icon-button edit-action" data-action="edit" data-id="${escapeHtml(sensor.id)}" type="button" aria-label="Chỉnh sửa ${escapeHtml(sensor.name)}">${icons.edit}</button>
        <button class="icon-button delete-action" data-action="delete" data-id="${escapeHtml(sensor.id)}" type="button" aria-label="Xóa ${escapeHtml(sensor.name)}">${icons.delete}</button>
      </div></td>
    </tr>`).join("");

  const hasSensors = sensors.length > 0;
  emptyState.hidden = visibleSensors.length > 0;
  if (!hasSensors) {
    emptyTitle.textContent = "Chưa có cảm biến nào";
    emptyCopy.textContent = "Thêm cảm biến đầu tiên để bắt đầu quản lý thiết bị của bạn.";
  } else {
    emptyTitle.textContent = "Không tìm thấy cảm biến";
    emptyCopy.textContent = "Thử thay đổi từ khóa hoặc bộ lọc trạng thái.";
  }
  document.querySelector("#empty-add-button").hidden = hasSensors;
  document.querySelector("#results-label").textContent = `Đang hiển thị ${visibleSensors.length} / ${sensors.length} cảm biến`;
  renderSummary();
}

function renderSimulatorSensors() {
  const knownIds = new Set(sensors.map((sensor) => sensor.id));
  for (const id of selectedSimulatorIds) {
    if (!knownIds.has(id)) selectedSimulatorIds.delete(id);
  }
  for (const id of simulationResults.keys()) {
    if (!knownIds.has(id)) simulationResults.delete(id);
  }

  if (!sensors.length) {
    simulatorSensorList.innerHTML = '<div class="simulator-empty">Chưa có cảm biến. Hãy thêm cảm biến hoặc tạo cảm biến mẫu để bắt đầu.</div>';
  } else {
    simulatorSensorList.innerHTML = sensors.map((sensor) => {
      const result = simulationResults.get(sensor.id);
      let resultLabel = "Chưa gửi";
      let resultClass = "";
      if (result) {
        resultClass = result.success ? "success" : "failure";
        resultLabel = result.success
          ? `${escapeHtml(result.value)} ${escapeHtml(result.unit)} · Đã xếp hàng`
          : `Lỗi: ${escapeHtml(result.message)}`;
      }
      return `<label class="simulator-sensor-row">
        <input type="checkbox" data-simulator-id="${escapeHtml(sensor.id)}" ${selectedSimulatorIds.has(sensor.id) ? "checked" : ""} ${simulationTimer ? "disabled" : ""}>
        <span class="simulator-sensor-copy"><strong>${escapeHtml(sensor.name)}</strong><small>${escapeHtml(sensor.code)} · ${escapeHtml(sensor.type)} (${escapeHtml(sensor.unit)})</small></span>
        <span class="simulator-sensor-result ${resultClass}">${resultLabel}</span>
      </label>`;
    }).join("");
  }

  const selectedCount = selectedSimulatorIds.size;
  document.querySelector("#simulator-selection-count").textContent = `${selectedCount} đã chọn`;
  const selectAll = document.querySelector("#select-all-simulators");
  selectAll.checked = selectedCount > 0 && selectedCount === sensors.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < sensors.length;
  selectAll.disabled = !sensors.length || Boolean(simulationTimer);
  document.querySelector("#simulation-interval").disabled = Boolean(simulationTimer);
  document.querySelector("#create-demo-sensors").disabled = Boolean(simulationTimer);
  document.querySelector("#start-simulation-button").disabled = Boolean(simulationTimer) || selectedCount === 0;
  document.querySelector("#stop-simulation-button").disabled = !simulationTimer;
  document.querySelector("#simulation-success-count").textContent = `${simulationSuccessCount} thông điệp đã xếp hàng`;

  if (recentSimulationLog.length) {
    simulationLog.innerHTML = recentSimulationLog.map((entry) => `
      <div class="simulation-log-entry ${entry.success ? "success" : "failure"}">
        <span>${escapeHtml(entry.name)} · ${entry.success ? `${escapeHtml(entry.value)} ${escapeHtml(entry.unit)} · đã xếp hàng` : `Lỗi: ${escapeHtml(entry.message)}`}</span>
        <time>${escapeHtml(entry.time)}</time>
      </div>`).join("");
  } else {
    simulationLog.innerHTML = '<p class="simulation-log-empty">Chưa có dữ liệu gửi.</p>';
  }
}

async function loadSensors() {
  refreshButton.classList.add("loading");
  try {
    sensors = await request("/sensors");
    sensorsById.clear();
    sensors.forEach((sensor) => sensorsById.set(sensor.id, sensor));
    renderRows();
    renderSimulatorSensors();
    populateLatestSensorFilters();
    populateHistorySensorSelect();
  } catch (error) {
    showToast(`Không thể tải danh sách cảm biến: ${error.message}`, true);
  } finally {
    refreshButton.classList.remove("loading");
  }
}

function populateLatestSensorFilters() {
  const previousSensorId = latestSensorSelect.value;
  const previousType = latestTypeFilter.value || "all";
  const types = [...new Set(sensors.map((sensor) => sensor.type))].sort((a, b) => a.localeCompare(b, "vi"));
  latestTypeFilter.innerHTML = [
    '<option value="all">Tất cả loại</option>',
    ...types.map((type) => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`),
  ].join("");
  latestTypeFilter.value = types.includes(previousType) ? previousType : "all";
  const availableSensors = sensors.filter(
    (sensor) => latestTypeFilter.value === "all" || sensor.type === latestTypeFilter.value,
  );
  latestSensorSelect.innerHTML = availableSensors.map(
    (sensor) => `<option value="${escapeHtml(sensor.id)}">${escapeHtml(sensor.name)} · ${escapeHtml(sensor.code)}</option>`,
  ).join("");
  const selectedSensor = availableSensors.find((sensor) => sensor.id === previousSensorId) || availableSensors[0];
  latestSensorSelect.value = selectedSensor ? selectedSensor.id : "";
  latestSensorSelect.disabled = availableSensors.length === 0;
  latestTypeFilter.disabled = types.length === 0;

  if (!selectedSensor) {
    latestReadingRequestId += 1;
    latestRefreshButton.classList.remove("loading");
    renderLatestReading(null, null);
  } else if (selectedSensor.id !== previousSensorId) {
    loadLatestReading();
  }
}

function renderLatestReading(reading, sensor) {
  const empty = document.querySelector("#latest-reading-empty");
  const details = document.querySelector("#latest-reading-details");
  if (!reading || !sensor) {
    details.hidden = true;
    empty.hidden = false;
    empty.textContent = reading === null && sensor === null
      ? "Chưa có cảm biến phù hợp với bộ lọc đã chọn."
      : "Cảm biến này chưa có số đo được xử lý.";
    return;
  }

  empty.hidden = true;
  details.hidden = false;
  document.querySelector("#latest-sensor-label").textContent = `${sensor.name} · ${sensor.code} · ${sensor.type}`;
  document.querySelector("#latest-reading-value").textContent = reading.value;
  document.querySelector("#latest-reading-unit").textContent = reading.unit;
  document.querySelector("#latest-reading-time").textContent = formatAlertDate(reading.recordedAt);
  const status = document.querySelector("#latest-reading-status");
  status.className = `reading-status ${reading.thresholdStatus === "normal" ? "reading-status-normal" : "reading-status-warning"}`;
  status.textContent = reading.thresholdStatus === "normal"
    ? "Bình thường"
    : reading.thresholdStatus === "below_threshold" ? "Cảnh báo · Dưới ngưỡng" : "Cảnh báo · Vượt ngưỡng";
}

async function loadLatestReading() {
  const sensorId = latestSensorSelect.value;
  const sensor = sensorsById.get(sensorId);
  const requestId = ++latestReadingRequestId;
  if (!sensorId || !sensor) {
    latestRefreshButton.classList.remove("loading");
    renderLatestReading(null, null);
    return;
  }

  latestRefreshButton.classList.add("loading");
  try {
    const reading = await request(`/sensors/${encodeURIComponent(sensorId)}/readings/latest`);
    if (requestId === latestReadingRequestId) renderLatestReading(reading, sensor);
  } catch (error) {
    if (requestId === latestReadingRequestId) {
      const empty = document.querySelector("#latest-reading-empty");
      document.querySelector("#latest-reading-details").hidden = true;
      empty.hidden = false;
      empty.textContent = `Không thể tải số đo mới nhất: ${error.message}`;
    }
  } finally {
    if (requestId === latestReadingRequestId) latestRefreshButton.classList.remove("loading");
  }
}

function populateHistorySensorSelect() {
  const previousSensorId = historySensorSelect.value;
  historySensorSelect.innerHTML = sensors.map(
    (sensor) => `<option value="${escapeHtml(sensor.id)}">${escapeHtml(sensor.name)} · ${escapeHtml(sensor.code)}</option>`,
  ).join("");
  const selectedSensor = sensors.find((sensor) => sensor.id === previousSensorId) || sensors[0];
  historySensorSelect.value = selectedSensor ? selectedSensor.id : "";
  historySensorSelect.disabled = sensors.length === 0;
  historySearchButton.disabled = sensors.length === 0 || historyLoading;
  if (!selectedSensor) {
    historyRequestId += 1;
    historyLoading = false;
    historySearchButton.disabled = true;
    historySearchButton.textContent = "Tra cứu dữ liệu";
    historyCurrentPage = 0;
    historyReadings = [];
    document.querySelector("#history-table-body").replaceChildren();
    document.querySelector("#history-results-label").textContent = "Chưa có cảm biến để tra cứu";
    document.querySelector("#history-page-label").textContent = "Trang 0 / 0";
    document.querySelector("#history-previous-button").disabled = true;
    document.querySelector("#history-next-button").disabled = true;
    drawHistoryChart([]);
  } else if (selectedSensor.id !== previousSensorId) {
    loadHistory(1);
  }
}

function renderHistory(result) {
  historyReadings = result.readings;
  const labels = {
    normal: "Bình thường",
    below_threshold: "Dưới ngưỡng",
    above_threshold: "Vượt ngưỡng",
  };
  document.querySelector("#history-table-body").innerHTML = historyReadings.map((reading) => `
    <tr>
      <td>${escapeHtml(formatAlertDate(reading.recordedAt))}</td>
      <td><strong>${escapeHtml(reading.value)} ${escapeHtml(reading.unit)}</strong></td>
      <td><span class="alert-status ${reading.thresholdStatus === "normal" ? "alert-status-resolved" : "alert-status-open"}">${labels[reading.thresholdStatus]}</span></td>
    </tr>`).join("");
  document.querySelector("#history-results-label").textContent = `${result.total} số đo phù hợp`;
  historyCurrentPage = result.page;
  document.querySelector("#history-page-label").textContent = result.totalPages
    ? `Trang ${result.page} / ${result.totalPages}`
    : "Trang 0 / 0";
  document.querySelector("#history-previous-button").disabled = result.page <= 1;
  document.querySelector("#history-next-button").disabled = result.page >= result.totalPages;
  drawHistoryChart(historyReadings);
}

function drawHistoryChart(readings) {
  const canvas = document.querySelector("#history-chart");
  const empty = document.querySelector("#history-chart-empty");
  if (!readings.length) {
    canvas.hidden = true;
    empty.hidden = false;
    return;
  }

  canvas.hidden = false;
  empty.hidden = true;
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = 220;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const context = canvas.getContext("2d");
  context.scale(ratio, ratio);
  context.clearRect(0, 0, width, height);

  const values = readings.map((reading) => reading.value);
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const valueRange = maximum - minimum || Math.max(Math.abs(maximum) * 0.1, 1);
  const chartMinimum = minimum - valueRange * 0.05;
  const chartMaximum = maximum + valueRange * 0.05;
  const range = chartMaximum - chartMinimum;
  const padding = { top: 16, right: 16, bottom: 30, left: 44 };
  const chartWidth = Math.max(width - padding.left - padding.right, 1);
  const chartHeight = height - padding.top - padding.bottom;
  const sortedReadings = [...readings].sort(
    (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt),
  );
  const startTime = Date.parse(sortedReadings[0].recordedAt);
  const endTime = Date.parse(sortedReadings[sortedReadings.length - 1].recordedAt);
  const timeRange = endTime - startTime;
  const points = sortedReadings.map((reading) => ({
      x: padding.left + (timeRange === 0
        ? chartWidth / 2
        : ((Date.parse(reading.recordedAt) - startTime) / timeRange) * chartWidth),
      y: padding.top + ((chartMaximum - reading.value) / range) * chartHeight,
      reading,
    }));

  context.font = "10px DM Sans, sans-serif";
  context.textAlign = "right";
  context.fillStyle = "#8993a5";
  for (let index = 0; index < 4; index += 1) {
    const fraction = index / 3;
    const y = padding.top + fraction * chartHeight;
    const value = chartMaximum - fraction * range;
    context.strokeStyle = "#e9edf4";
    context.beginPath();
    context.moveTo(padding.left, y);
    context.lineTo(width - padding.right, y);
    context.stroke();
    context.fillText(Number(value.toPrecision(4)).toString(), padding.left - 7, y + 3);
  }

  context.beginPath();
  points.forEach((point, index) => {
    if (index === 0) context.moveTo(point.x, point.y);
    else context.lineTo(point.x, point.y);
  });
  context.strokeStyle = "#4778f5";
  context.lineWidth = 2;
  context.stroke();
  points.forEach((point) => {
    context.beginPath();
    context.arc(point.x, point.y, 3, 0, Math.PI * 2);
    context.fillStyle = point.reading.thresholdStatus === "normal" ? "#20b582" : "#e0784e";
    context.fill();
  });

  context.textAlign = "left";
  context.fillStyle = "#8993a5";
  context.fillText(formatAlertDate(points[0].reading.recordedAt), padding.left, height - 7);
  const lastLabel = formatAlertDate(points[points.length - 1].reading.recordedAt);
  context.textAlign = "right";
  context.fillText(lastLabel, width - padding.right, height - 7);
}

async function loadHistory(page = 1) {
  const sensorId = historySensorSelect.value;
  const sensor = sensorsById.get(sensorId);
  if (!sensorId || !sensor) return;

  const requestId = ++historyRequestId;
  const params = new URLSearchParams({ page: String(page), limit: "50" });
  for (const [fieldId, parameter] of [
    ["history-start", "start"],
    ["history-end", "end"],
    ["history-min-value", "minValue"],
    ["history-max-value", "maxValue"],
    ["history-status-filter", "thresholdStatus"],
  ]) {
    const value = document.querySelector(`#${fieldId}`).value;
    if (!value) continue;
    if (parameter === "start" || parameter === "end") {
      const timestamp = new Date(value);
      if (!Number.isFinite(timestamp.getTime())) {
        document.querySelector("#history-error").textContent = `${parameter} không hợp lệ.`;
        document.querySelector("#history-error").hidden = false;
        return;
      }
      params.set(parameter, timestamp.toISOString());
    } else {
      params.set(parameter, value);
    }
  }

  const error = document.querySelector("#history-error");
  error.hidden = true;
  historyLoading = true;
  historySearchButton.disabled = true;
  historySearchButton.textContent = "Đang tra cứu...";
  try {
    const result = await request(
      `/sensors/${encodeURIComponent(sensorId)}/readings?${params.toString()}`,
    );
    if (requestId === historyRequestId) renderHistory(result);
  } catch (requestError) {
    if (requestId === historyRequestId) {
      error.textContent = `Không thể tra cứu lịch sử: ${requestError.message}`;
      error.hidden = false;
    }
  } finally {
    if (requestId === historyRequestId) {
      historyLoading = false;
      historySearchButton.disabled = sensors.length === 0;
      historySearchButton.textContent = "Tra cứu dữ liệu";
    }
  }
}

function formatAlertDate(value) {
  return new Intl.DateTimeFormat("vi-VN", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).format(new Date(value));
}

async function loadAlerts(silent = false) {
  alertRefreshButton.classList.add("loading");
  try {
    const status = encodeURIComponent(alertStatusFilter.value);
    const result = await request(`/alerts?status=${status}&limit=200`);
    const activeCount = result.counts.active;
    document.querySelector("#alert-count").textContent = activeCount;
    document.querySelector("#alert-panel-count").textContent = activeCount;
    alertTableBody.innerHTML = result.alerts.map((alert) => {
      const direction = alert.alertType === "below_threshold" ? "Dưới ngưỡng" : "Vượt ngưỡng";
      const statusLabel = {
        open: "Chưa xác nhận",
        acknowledged: "Đã xác nhận",
        resolved: "Đã xử lý",
      }[alert.status];
      const severityLabel = {
        warning: "Cảnh báo",
        critical: "Nghiêm trọng",
      }[alert.severity] || alert.severity;
      const acknowledgeButton = alert.status === "open"
        ? `<button class="button button-secondary button-small acknowledge-alert" data-alert-id="${escapeHtml(alert.id)}" type="button">Xác nhận</button>`
        : "";
      return `<tr>
        <td><span class="sensor-name">${escapeHtml(alert.sensorName)}</span><span class="sensor-code">${escapeHtml(alert.sensorCode)}</span></td>
        <td><span class="alert-type">${direction}</span><span class="unit-label">${escapeHtml(severityLabel)}</span></td>
        <td><strong>${escapeHtml(alert.lastValue)} ${escapeHtml(alert.unit)}</strong><span class="sensor-code">Ngưỡng: ${escapeHtml(alert.thresholdValue)} ${escapeHtml(alert.unit)} · ${alert.occurrences} lần</span></td>
        <td><span class="alert-status alert-status-${escapeHtml(alert.status)}">${statusLabel}</span></td>
        <td>${escapeHtml(formatAlertDate(alert.lastSeenAt))}</td>
        <td>${acknowledgeButton}</td>
      </tr>`;
    }).join("");
    document.querySelector("#alert-empty-state").hidden = result.alerts.length > 0;
    document.querySelector("#alert-results-label").textContent = `Đang hiển thị ${result.alerts.length} sự kiện`;
  } catch (error) {
    if (!silent) showToast(`Không thể tải cảnh báo: ${error.message}`, true);
  } finally {
    alertRefreshButton.classList.remove("loading");
  }
}

function updateRealtimeStatus(status, connected) {
  const indicator = document.querySelector("#realtime-indicator");
  document.querySelector("#realtime-status").textContent = status;
  indicator.classList.toggle("offline", !connected);
  indicator.setAttribute("aria-label", connected ? "Đang hoạt động" : "Mất kết nối");
}

function handleRealtimeMessage(message) {
  if (message.type === "clients.count") {
    if (!message.data || !Number.isInteger(message.data.count)) return;
    document.querySelector("#realtime-client-count").textContent = `${message.data.count} client đang kết nối`;
    return;
  }
  if (message.type === "sensor.updated") {
    if (!message.data || typeof message.data.id !== "string") return;
    const sensor = sensorsById.get(message.data.id);
    if (!sensor) {
      loadSensors();
      return;
    }
    sensor.status = message.data.status;
    sensor.lastSeenAt = message.data.lastSeenAt;
    renderRows();
    renderSimulatorSensors();
    if (
      latestSensorSelect.value === sensor.id &&
      typeof message.data.value === "number" &&
      typeof message.data.unit === "string" &&
      typeof message.data.recordedAt === "string"
    ) {
      latestReadingRequestId += 1;
      latestRefreshButton.classList.remove("loading");
      renderLatestReading({
        value: message.data.value,
        unit: message.data.unit,
        recordedAt: message.data.recordedAt,
        thresholdStatus: message.data.thresholdStatus,
      }, sensor);
    }
    return;
  }
  if (message.type === "alert.created") {
    const alert = message.data;
    if (!alert || typeof alert.eventId !== "string") return;
    if (receivedAlertEventIds.has(alert.eventId)) return;
    receivedAlertEventIds.add(alert.eventId);
    if (receivedAlertEventIds.size > 100) {
      receivedAlertEventIds.delete(receivedAlertEventIds.values().next().value);
    }
    loadAlerts(true);
    const direction = alert.alertType === "below_threshold" ? "dưới ngưỡng" : "vượt ngưỡng";
    showToast(`${alert.sensorName}: giá trị ${alert.value} ${alert.unit} ${direction}.`);
  }
}

function connectRealtime() {
  clearTimeout(realtimeReconnectTimer);
  if (!("WebSocket" in window)) {
    updateRealtimeStatus("WebSocket không được hỗ trợ", false);
    return;
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
  realtimeSocket = socket;
  socket.addEventListener("open", () => {
    realtimeReconnectDelay = 1000;
    updateRealtimeStatus("Đã kết nối realtime", true);
  });
  socket.addEventListener("message", (event) => {
    try {
      handleRealtimeMessage(JSON.parse(event.data));
    } catch (error) {
      console.error("Could not process WebSocket message:", error);
    }
  });
  socket.addEventListener("error", () => updateRealtimeStatus("Lỗi kết nối realtime", false));
  socket.addEventListener("close", () => {
    updateRealtimeStatus("Mất kết nối · đang thử lại", false);
    realtimeReconnectTimer = setTimeout(connectRealtime, realtimeReconnectDelay);
    realtimeReconnectDelay = Math.min(realtimeReconnectDelay * 2, 30000);
  });
}

function openDialog(sensor = null) {
  editingId = sensor ? sensor.id : null;
  form.reset();
  formError.hidden = true;
  document.querySelector("#dialog-title").textContent = sensor ? "Cập nhật cảm biến" : "Thêm cảm biến mới";
  document.querySelector("#save-button").textContent = sensor ? "Lưu thay đổi" : "Lưu cảm biến";
  if (sensor) {
    for (const [key, value] of Object.entries(sensor)) {
      const field = form.elements.namedItem(key);
      if (field && value !== null && value !== undefined) field.value = value;
    }
    for (const field of ["minThreshold", "maxThreshold"]) {
      if (sensor[field] === null) form.elements.namedItem(field).value = "";
    }
  } else {
    form.elements.namedItem("status").value = "offline";
  }
  dialog.showModal();
  form.elements.namedItem("code").focus();
}

function closeDialog() {
  dialog.close();
  editingId = null;
}

function getFormPayload() {
  const values = new FormData(form);
  const numberOrNull = (value) => value === "" ? null : Number(value);
  return {
    code: values.get("code").trim(),
    name: values.get("name").trim(),
    type: values.get("type").trim(),
    unit: values.get("unit").trim(),
    location: values.get("location").trim(),
    minThreshold: numberOrNull(values.get("minThreshold")),
    maxThreshold: numberOrNull(values.get("maxThreshold")),
    status: values.get("status"),
  };
}

function focusSearchShortcut(event) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "k") {
    event.preventDefault();
    searchInput.focus();
  }
}

function openSimulator() {
  if (!simulatorSelectionInitialized && sensors.length) {
    sensors.forEach((sensor) => selectedSimulatorIds.add(sensor.id));
    simulatorSelectionInitialized = true;
  }
  renderSimulatorSensors();
  simulatorDialog.showModal();
}

function getSimulatedValue(sensor) {
  const description = `${sensor.type} ${sensor.name} ${sensor.unit}`.toLocaleLowerCase();
  let minimum;
  let maximum;
  if (description.includes("nhiệt") || description.includes("temperature") || sensor.unit.toLocaleLowerCase() === "°c") {
    minimum = 18;
    maximum = 35;
  } else if (description.includes("ẩm") || description.includes("humidity") || sensor.unit === "%") {
    minimum = 35;
    maximum = 80;
  } else if (description.includes("ánh sáng") || description.includes("light") || description.includes("lux")) {
    minimum = 100;
    maximum = 1000;
  } else if (sensor.minThreshold !== null && sensor.maxThreshold !== null) {
    minimum = sensor.minThreshold;
    maximum = sensor.maxThreshold;
  } else if (sensor.minThreshold !== null) {
    minimum = sensor.minThreshold;
    maximum = sensor.minThreshold + 20;
  } else if (sensor.maxThreshold !== null) {
    minimum = sensor.maxThreshold - 20;
    maximum = sensor.maxThreshold;
  } else {
    minimum = 0;
    maximum = 100;
  }
  const value = minimum + Math.random() * (maximum - minimum);
  return maximum - minimum >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
}

async function sendSimulationBatch() {
  if (simulationSending || !simulationTimer) return;
  simulationSending = true;
  const activeSensors = sensors.filter((sensor) => selectedSimulatorIds.has(sensor.id));
  const outcomes = await Promise.all(activeSensors.map(async (sensor) => {
    const value = getSimulatedValue(sensor);
    try {
      const reading = await request(`/sensors/${encodeURIComponent(sensor.id)}/readings`, {
        method: "POST",
        body: JSON.stringify({ value }),
      });
      simulationSuccessCount += 1;
      return {
        id: sensor.id,
        name: sensor.name,
        success: true,
        value: reading.value,
        unit: reading.unit,
        messageId: reading.messageId,
      };
    } catch (error) {
      return { id: sensor.id, name: sensor.name, success: false, value, unit: sensor.unit, message: error.message };
    }
  }));

  const time = new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
  for (const outcome of outcomes) {
    const result = { ...outcome, time };
    simulationResults.set(outcome.id, result);
    recentSimulationLog.unshift(result);
  }
  recentSimulationLog.splice(30);
  simulationSending = false;
  renderSimulatorSensors();
  renderRows();
}

function startSimulation() {
  const selected = sensors.filter((sensor) => selectedSimulatorIds.has(sensor.id));
  if (!selected.length) return;

  const status = document.querySelector("#simulation-status");
  status.textContent = `Đang mô phỏng ${selected.length} cảm biến · gửi mỗi ${Number(document.querySelector("#simulation-interval").value) / 1000} giây`;
  status.classList.add("running");
  simulationTimer = setInterval(sendSimulationBatch, Number(document.querySelector("#simulation-interval").value));
  simulationRefreshTimer = setInterval(loadSensors, 2000);
  renderSimulatorSensors();
  sendSimulationBatch();
}

function stopSimulation() {
  if (simulationTimer) clearInterval(simulationTimer);
  if (simulationRefreshTimer) clearInterval(simulationRefreshTimer);
  simulationTimer = null;
  simulationRefreshTimer = null;
  const status = document.querySelector("#simulation-status");
  status.textContent = "Đã dừng mô phỏng. Lịch sử gửi vẫn được giữ trong hộp thoại.";
  status.classList.remove("running");
  renderSimulatorSensors();
}

async function createDemoSensors() {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const definitions = [
    { code: `SIM-TEMP-${suffix}`, name: "Cảm biến nhiệt độ giả lập", type: "Nhiệt độ", unit: "°C", minThreshold: 10, maxThreshold: 40 },
    { code: `SIM-HUM-${suffix}`, name: "Cảm biến độ ẩm giả lập", type: "Độ ẩm", unit: "%", minThreshold: 30, maxThreshold: 85 },
    { code: `SIM-LIGHT-${suffix}`, name: "Cảm biến ánh sáng giả lập", type: "Ánh sáng", unit: "lux", minThreshold: 100, maxThreshold: 1000 },
  ];
  const button = document.querySelector("#create-demo-sensors");
  button.disabled = true;
  try {
    const created = await Promise.all(definitions.map((definition) => request("/sensors", {
      method: "POST",
      body: JSON.stringify({ ...definition, location: "Khu vực mô phỏng", status: "offline" }),
    })));
    await loadSensors();
    const createdIds = new Set(created.map((sensor) => sensor.id));
    createdIds.forEach((id) => selectedSimulatorIds.add(id));
    simulatorSelectionInitialized = true;
    renderSimulatorSensors();
    showToast("Đã tạo 3 cảm biến mẫu. Chọn chu kỳ và bắt đầu mô phỏng.");
  } catch (error) {
    showToast(`Không thể tạo cảm biến mẫu: ${error.message}`, true);
  } finally {
    button.disabled = Boolean(simulationTimer);
  }
}

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("vi-VN", {
  weekday: "short", day: "numeric", month: "long", year: "numeric",
}).format(new Date());

document.querySelector("#add-sensor-button").addEventListener("click", () => openDialog());
document.querySelector("#empty-add-button").addEventListener("click", () => openDialog());
document.querySelector("#close-dialog-button").addEventListener("click", closeDialog);
document.querySelector("#cancel-button").addEventListener("click", closeDialog);
document.querySelector("#refresh-button").addEventListener("click", loadSensors);
latestTypeFilter.addEventListener("change", populateLatestSensorFilters);
latestSensorSelect.addEventListener("change", loadLatestReading);
latestRefreshButton.addEventListener("click", loadLatestReading);
historySensorSelect.addEventListener("change", () => loadHistory(1));
historyForm.addEventListener("submit", (event) => {
  event.preventDefault();
  loadHistory(1);
});
document.querySelector("#history-previous-button").addEventListener("click", () => {
  if (historyCurrentPage > 1) loadHistory(historyCurrentPage - 1);
});
document.querySelector("#history-next-button").addEventListener("click", () => {
  loadHistory(historyCurrentPage + 1);
});
window.addEventListener("resize", () => drawHistoryChart(historyReadings));
alertRefreshButton.addEventListener("click", () => loadAlerts());
alertStatusFilter.addEventListener("change", () => loadAlerts());
document.querySelector("#simulator-button").addEventListener("click", openSimulator);
document.querySelector("#simulator-nav-button").addEventListener("click", openSimulator);
document.querySelector("#close-simulator-button").addEventListener("click", () => simulatorDialog.close());
document.querySelector("#select-all-simulators").addEventListener("change", (event) => {
  selectedSimulatorIds.clear();
  if (event.target.checked) sensors.forEach((sensor) => selectedSimulatorIds.add(sensor.id));
  renderSimulatorSensors();
});
simulatorSensorList.addEventListener("change", (event) => {
  const checkbox = event.target.closest("input[data-simulator-id]");
  if (!checkbox) return;
  const sensor = sensorsById.get(checkbox.dataset.simulatorId);
  if (!sensor) return;
  if (checkbox.checked) selectedSimulatorIds.add(sensor.id);
  else selectedSimulatorIds.delete(sensor.id);
  renderSimulatorSensors();
});
document.querySelector("#start-simulation-button").addEventListener("click", startSimulation);
document.querySelector("#stop-simulation-button").addEventListener("click", stopSimulation);
document.querySelector("#create-demo-sensors").addEventListener("click", createDemoSensors);
searchInput.addEventListener("input", renderRows);
statusFilter.addEventListener("change", renderRows);
document.addEventListener("keydown", focusSearchShortcut);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const wasEditing = Boolean(editingId);
  const button = document.querySelector("#save-button");
  button.disabled = true;
  formError.hidden = true;
  try {
    const method = editingId ? "PUT" : "POST";
    const path = editingId ? `/sensors/${encodeURIComponent(editingId)}` : "/sensors";
    await request(path, { method, body: JSON.stringify(getFormPayload()) });
    await loadSensors();
    closeDialog();
    showToast(wasEditing ? "Đã cập nhật cảm biến." : "Đã thêm cảm biến mới.");
  } catch (error) {
    formError.textContent = error.message;
    formError.hidden = false;
  } finally {
    button.disabled = false;
  }
});

tableBody.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const sensor = sensorsById.get(button.dataset.id);
  if (!sensor) return;
  if (button.dataset.action === "edit") {
    openDialog(sensor);
    return;
  }
  if (!window.confirm(`Bạn có chắc muốn xóa cảm biến "${sensor.name}"?`)) return;
  try {
    await request(`/sensors/${encodeURIComponent(sensor.id)}`, { method: "DELETE" });
    await loadSensors();
    showToast("Đã xóa cảm biến.");
  } catch (error) {
    showToast(`Không thể xóa cảm biến: ${error.message}`, true);
  }
});

alertTableBody.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-alert-id]");
  if (!button) return;
  button.disabled = true;
  try {
    await request(`/alerts/${encodeURIComponent(button.dataset.alertId)}/acknowledge`, { method: "POST" });
    await loadAlerts(true);
    showToast("Đã xác nhận cảnh báo.");
  } catch (error) {
    showToast(`Không thể xác nhận cảnh báo: ${error.message}`, true);
    button.disabled = false;
  }
});

document.querySelector("#export-button").addEventListener("click", () => {
  const headers = ["Mã cảm biến", "Tên", "Loại", "Đơn vị", "Vị trí", "Ngưỡng dưới", "Ngưỡng trên", "Trạng thái"];
  const rows = sensors.map((sensor) => [
    sensor.code, sensor.name, sensor.type, sensor.unit, sensor.location,
    sensor.minThreshold ?? "", sensor.maxThreshold ?? "",
    sensor.status === "online" ? "Trực tuyến" : "Ngoại tuyến",
  ]);
  const escapeCsv = (value) => `"${String(value).replace(/"/g, '""')}"`;
  const csv = [headers, ...rows].map((row) => row.map(escapeCsv).join(",")).join("\r\n");
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "danh-sach-cam-bien.csv";
  link.click();
  URL.revokeObjectURL(url);
});

loadSensors();
loadAlerts();
connectRealtime();
setInterval(() => loadAlerts(true), 15000);
