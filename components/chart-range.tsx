import { chartRanges, type ChartRange } from "@/lib/chart";
export function ChartRangeControls({
  range,
  onChange,
}: {
  range: ChartRange;
  onChange: (range: ChartRange) => void;
}) {
  return (
    <div className="chart-ranges" role="group" aria-label="Chart time range">
      {chartRanges.map((value) => (
        <button
          type="button"
          key={value}
          aria-label={value === 1440 ? "1 day" : value === 60 ? "1 hour" : `${value} minutes`}
          aria-pressed={range === value}
          onClick={() => onChange(value)}
        >
          {value === 1440 ? "1d" : value === 60 ? "1h" : `${value}m`}
        </button>
      ))}
    </div>
  );
}
