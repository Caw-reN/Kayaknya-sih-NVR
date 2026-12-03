import React from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

export interface DropdownOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface DropdownProps {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  icon?: React.ReactNode;
  className?: string;
  disabled?: boolean;
}

export const Dropdown: React.FC<DropdownProps> = ({
  value,
  options,
  onChange,
  placeholder = 'Pilih opsi...',
  icon,
  className = '',
  disabled = false,
}) => {
  const selected = options.find((o) => o.value === value);

  return (
    <Select
      value={selected ? value : undefined}
      onValueChange={onChange}
      disabled={disabled || options.length === 0}
    >
      <SelectTrigger className={cn('w-full', className)}>
        <span className="flex items-center gap-2 truncate">
          {icon && <span className="text-primary shrink-0">{icon}</span>}
          <SelectValue placeholder={placeholder}>
            {selected ? selected.label : placeholder}
          </SelectValue>
        </span>
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            <div className="flex flex-col">
              <span className="font-semibold text-foreground">{opt.label}</span>
              {opt.sublabel && (
                <span className="text-[10px] text-muted-foreground">{opt.sublabel}</span>
              )}
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};
