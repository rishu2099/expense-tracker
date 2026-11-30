import React, { useEffect, useState } from "react";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import { useUserAuth } from "../../hooks/useUserAuth";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import ExpenseOverview from "../../components/Expense/ExpenseOverview";
import TransactionInfoCard from "../../components/Cards/TransactionInfoCard";
import AddExpenseModal from "../../components/Expense/AddExpenseModal";
import moment from "moment";
import { LuDownload } from "react-icons/lu";
import toast, { Toaster } from "react-hot-toast";

const Expense = () => {
  useUserAuth();

  const [expenseData, setExpenseData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [openAddExpenseModal, setOpenAddExpenseModal] = useState(false);

  // Get all expense details
  const fetchExpenseDetails = async () => {
    if (loading) return;

    setLoading(true);

    try {
      const response = await axiosInstance.get(
        API_PATHS.EXPENSE.GET_ALL_EXPENSE
      );

      if (response.data) {
        setExpenseData(response.data);
      }
    } catch (error) {
      console.error(
        "Something went wrong. Please try again.",
        error
      );
    } finally {
      setLoading(false);
    }
  };

  // Handle Add Expense
  const handleAddExpense = async (expense) => {
    const { category, amount, date, icon } = expense;

    // Validation: Check for missing fields
    if (!category || !category.trim()) {
      toast.error("Please enter the category");
      return;
    }

    if (!amount || isNaN(amount) || Number(amount) <= 0) {
      toast.error("Please enter a valid positive amount");
      return;
    }

    if (!date) {
      toast.error("Please select a date");
      return;
    }

    try {
      await axiosInstance.post(API_PATHS.EXPENSE.ADD_EXPENSE, {
        category: category.trim(),
        amount: Number(amount),
        date,
        icon: icon || "",
      });

      toast.success("Expense added successfully");
      setOpenAddExpenseModal(false);
      fetchExpenseDetails();
    } catch (error) {
      console.error(
        "Error adding expense:",
        error.response?.data?.message || error.message
      );
      toast.error(
        error.response?.data?.message || "Failed to add expense"
      );
    }
  };

  // Handle delete expense
  const deleteExpense = async (id) => {
    try {
      await axiosInstance.delete(API_PATHS.EXPENSE.DELETE_EXPENSE(id));
      toast.success("Expense deleted successfully");
      fetchExpenseDetails();
    } catch (error) {
      console.error(
        "Error deleting expense:",
        error.response?.data?.message || error.message
      );
      toast.error("Failed to delete expense");
    }
  };

  // Handle Excel download
  const handleDownloadExcel = async () => {
    try {
      const response = await axiosInstance.get(
        API_PATHS.EXPENSE.DOWNLOAD_EXPENSE,
        {
          responseType: "blob",
        }
      );

      // Create a URL for the blob
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", "expense_details.xlsx");
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Error downloading expense details:", error);
      toast.error("Failed to download expense details");
    }
  };

  useEffect(() => {
    fetchExpenseDetails();
  }, []);

  return (
    <DashboardLayout activeMenu="Expense">
      <div className="my-5 mx-auto">
        <ExpenseOverview
          transactions={expenseData}
          onAddExpense={() => setOpenAddExpenseModal(true)}
        />

        <div className="card mt-6">
          <div className="flex items-center justify-between">
            <h5 className="text-lg">All Expenses</h5>

            <button className="card-btn" onClick={handleDownloadExcel}>
              <LuDownload className="text-base" /> Download
            </button>
          </div>

          {loading ? (
            <div className="py-8 text-center text-gray-400 text-sm">
              Loading expense details...
            </div>
          ) : expenseData.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
              {expenseData.map((item) => (
                <TransactionInfoCard
                  key={item._id}
                  title={item.category}
                  icon={item.icon}
                  date={moment(item.date).format("Do MMM YYYY")}
                  amount={item.amount}
                  type="expense"
                  onDelete={() => deleteExpense(item._id)}
                />
              ))}
            </div>
          ) : (
            <div className="py-8 text-center text-gray-400 text-sm">
              No expenses found.
            </div>
          )}
        </div>
      </div>

      {openAddExpenseModal && (
        <AddExpenseModal
          isOpen={openAddExpenseModal}
          onClose={() => setOpenAddExpenseModal(false)}
          onAddExpense={handleAddExpense}
        />
      )}

      <Toaster position="bottom-right" />
    </DashboardLayout>
  );
};

export default Expense;
