import React, { useState, useEffect } from "react";
import { LuX } from "react-icons/lu";
import Input from "../layouts/Inputs/input";
import EmojiPickerPopup from "./EmojiPickerPopup";

const AddIncomeModal = ({ isOpen, onClose, onAddIncome }) => {
  const [source, setSource] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [icon, setIcon] = useState("");

  const resetForm = () => {
    setSource("");
    setAmount("");
    setDate("");
    setIcon("");
  };

  useEffect(() => {
    if (!isOpen) {
      resetForm();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    onAddIncome({
      source,
      amount,
      date,
      icon,
    });
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={handleClose}
    >
      <div
        className="bg-white w-full max-w-[480px] rounded-2xl p-6 shadow-xl relative overflow-visible"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-2">
          <h5 className="text-lg font-semibold text-gray-900">Add Income</h5>
          <button
            type="button"
            className="text-gray-400 hover:text-gray-600 cursor-pointer p-1 rounded-full hover:bg-gray-100 transition-colors"
            onClick={handleClose}
          >
            <LuX className="text-xl" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4">
          <EmojiPickerPopup
            icon={icon}
            onSelect={(selectedIcon) => setIcon(selectedIcon)}
          />

          <Input
            value={source}
            onChange={({ target }) => setSource(target.value)}
            label="Income Source"
            placeholder="Freelance, Salary, etc"
            type="text"
          />

          <Input
            value={amount}
            onChange={({ target }) => setAmount(target.value)}
            label="Amount"
            placeholder=""
            type="number"
          />

          <Input
            value={date}
            onChange={({ target }) => setDate(target.value)}
            label="Date"
            placeholder="dd/mm/yyyy"
            type="date"
          />

          <div className="flex justify-end mt-6">
            <button
              type="submit"
              className="bg-primary hover:bg-primary/90 text-white text-xs font-medium px-5 py-2.5 rounded-lg cursor-pointer transition-colors"
            >
              Add Income
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AddIncomeModal;
