import React, { useEffect, useState } from 'react';
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface DatePickerProps {
  value: string; // YYYY-MM-DD
  onChange: (value: string) => void;
  className?: string;
}

const MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

const WEEKDAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function toYMD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseYMD(str: string): Date {
  const parts = str.split('-').map(Number);
  if (parts.length === 3 && !parts.some(isNaN)) {
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  return new Date();
}

export const DatePicker: React.FC<DatePickerProps> = ({ value, onChange, className = '' }) => {
  const [open, setOpen] = useState(false);
  const selectedDate = parseYMD(value);
  const [viewYear, setViewYear] = useState<number>(selectedDate.getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(selectedDate.getMonth());

  const todayStr = toYMD(new Date());

  useEffect(() => {
    const parsed = parseYMD(value);
    setViewYear(parsed.getFullYear());
    setViewMonth(parsed.getMonth());
  }, [value]);

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleSelectDate = (ymd: string) => {
    onChange(ymd);
    setOpen(false);
  };

  const handleYesterday = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    handleSelectDate(toYMD(d));
  };

  const handleToday = () => {
    handleSelectDate(todayStr);
  };

  const firstDayOfMonth = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const daysInPrevMonth = new Date(viewYear, viewMonth, 0).getDate();

  const calendarCells: { ymd: string; day: number; isCurrentMonth: boolean }[] = [];

  for (let i = firstDayOfMonth - 1; i >= 0; i--) {
    const d = new Date(viewYear, viewMonth - 1, daysInPrevMonth - i);
    calendarCells.push({ ymd: toYMD(d), day: d.getDate(), isCurrentMonth: false });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(viewYear, viewMonth, day);
    calendarCells.push({ ymd: toYMD(d), day, isCurrentMonth: true });
  }
  const remaining = 42 - calendarCells.length;
  for (let day = 1; day <= remaining; day++) {
    const d = new Date(viewYear, viewMonth + 1, day);
    calendarCells.push({ ymd: toYMD(d), day, isCurrentMonth: false });
  }

  const formattedDisplay = `${String(selectedDate.getDate()).padStart(2, '0')} ${
    SHORT_MONTHS[selectedDate.getMonth()]
  } ${selectedDate.getFullYear()}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn(
            'h-9 min-w-[155px] justify-between bg-secondary/40 hover:bg-card font-semibold',
            open && 'bg-card border-primary ring-2 ring-ring/15',
            className
          )}
        >
          <span className="flex items-center gap-2">
            <CalendarIcon className="w-3.5 h-3.5 text-primary shrink-0" />
            <span>{formattedDisplay}</span>
          </span>
          <ChevronDown
            className={cn(
              'w-4 h-4 text-muted-foreground shrink-0 transition-transform duration-200',
              open && 'rotate-180 text-primary'
            )}
          />
        </Button>
      </PopoverTrigger>

      <PopoverContent className="w-[284px] p-4 select-none">
        {/* Month / Year Navigation */}
        <div className="flex items-center justify-between mb-3.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={prevMonth}
            className="h-7 w-7"
            title="Bulan Sebelumnya"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <div className="text-xs font-bold text-foreground">
            {MONTH_NAMES[viewMonth]} {viewYear}
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={nextMonth}
            className="h-7 w-7"
            title="Bulan Berikutnya"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>

        {/* Weekday Labels */}
        <div className="grid grid-cols-7 gap-1 mb-1.5 text-center">
          {WEEKDAYS.map((wd) => (
            <div
              key={wd}
              className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground py-1"
            >
              {wd}
            </div>
          ))}
        </div>

        {/* Calendar Day Cells */}
        <div className="grid grid-cols-7 gap-1">
          {calendarCells.map((cell) => {
            const isSelected = cell.ymd === value;
            const isToday = cell.ymd === todayStr;
            return (
              <button
                key={cell.ymd}
                type="button"
                onClick={() => handleSelectDate(cell.ymd)}
                className={cn(
                  'h-8 w-full rounded-xl text-xs transition-all flex items-center justify-center',
                  isSelected
                    ? 'bg-primary text-primary-foreground font-bold shadow-sm shadow-primary/25'
                    : isToday
                    ? 'bg-accent text-accent-foreground font-bold ring-1 ring-blue-200 hover:bg-blue-100'
                    : cell.isCurrentMonth
                    ? 'text-foreground font-medium hover:bg-secondary'
                    : 'text-muted-foreground/45 font-normal hover:bg-secondary/50'
                )}
              >
                {cell.day}
              </button>
            );
          })}
        </div>

        {/* Quick Shortcuts Footer */}
        <div className="mt-3.5 pt-3 border-t border-border/70 flex items-center justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleYesterday}
            className="h-7 px-2.5 text-[11px]"
          >
            Kemarin
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleToday}
            className="h-7 px-3 text-[11px] bg-accent text-accent-foreground hover:bg-blue-100"
          >
            Hari Ini
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};
