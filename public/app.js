const tableBody = document.querySelector("#sensor-table-body");
const emptyState = document.querySelector("#empty-state");
const emptyTitle = document.querySelector("#empty-title");
const emptyCopy = document.querySelector("#empty-copy");
const dialog = document.querySelector("#sensor-dialog");
const form = document.querySelector("#sensor-form");
const formError = document.querySelector("#form-error");
const searchInput = document.querySelector("#search-input");
const statusFilter = document.querySelector("#status-filter");
const refreshButton = document.querySelector("#refresh-button");
const sensorsById = new Map();
let sensors = [];
let editingId = null;
let toastTimeout;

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

async function loadSensors() {
  refreshButton.classList.add("loading");
  try {
    sensors = await request("/sensors");
    sensorsById.clear();
    sensors.forEach((sensor) => sensorsById.set(sensor.id, sensor));
    renderRows();
  } catch (error) {
    showToast(`Không thể tải danh sách cảm biến: ${error.message}`, true);
  } finally {
    refreshButton.classList.remove("loading");
  }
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

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("vi-VN", {
  weekday: "short", day: "numeric", month: "long", year: "numeric",
}).format(new Date());

document.querySelector("#add-sensor-button").addEventListener("click", () => openDialog());
document.querySelector("#empty-add-button").addEventListener("click", () => openDialog());
document.querySelector("#close-dialog-button").addEventListener("click", closeDialog);
document.querySelector("#cancel-button").addEventListener("click", closeDialog);
document.querySelector("#refresh-button").addEventListener("click", loadSensors);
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
