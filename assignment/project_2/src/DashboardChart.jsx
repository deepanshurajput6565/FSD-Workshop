import {
  ArcElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
} from "chart.js";
import { Doughnut, Line } from "react-chartjs-2";

ChartJS.register(ArcElement, CategoryScale, Filler, Legend, LinearScale, LineElement, PointElement, Tooltip);

export default function DashboardChart({ kind, attendanceTrend = [], departments = [] }) {
  if (kind === "attendance") {
    const data = {
      labels: attendanceTrend.map((day) => day.label),
      datasets: [{
        label: "Present",
        data: attendanceTrend.map((day) => day.percentage),
        borderColor: "#6979ee",
        backgroundColor: "rgba(105, 121, 238, 0.14)",
        pointBackgroundColor: "#6979ee",
        fill: true,
        tension: 0.35,
      }],
    };
    const options = {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (context) => `${context.parsed.y}% present` } },
      },
      scales: { y: { min: 0, max: 100, ticks: { callback: (value) => `${value}%` } } },
    };
    return <Line data={data} options={options} />;
  }

  const data = {
    labels: departments.map((department) => department.name),
    datasets: [{
      data: departments.map((department) => department.count),
      backgroundColor: ["#6979ee", "#9a73d1", "#45a27a", "#e7a249", "#e77c72", "#5baaba"],
      borderWidth: 0,
    }],
  };
  return (
    <Doughnut
      data={data}
      options={{
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "bottom" } },
        cutout: "62%",
      }}
    />
  );
}
